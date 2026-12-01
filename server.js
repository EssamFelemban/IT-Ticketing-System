require('dotenv').config();
const express = require('express');
const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'itsm_ticketing', waitForConnections: true,
  connectionLimit: 10, queueLimit: 0, timezone: 'Z'
});
const sessionPool = mysql.createPool({ host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME || 'itsm_ticketing' });
const sessionStore = new MySQLStore({}, sessionPool);

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));
app.use(session({
  name: 'itsm.sid', secret: process.env.SESSION_SECRET || 'development-only-change-me',
  store: sessionStore, resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 8 * 60 * 60 * 1000 }
}));
app.use(express.static(path.join(__dirname, 'public')));

const safeUser = u => ({ id: u.id, name: u.full_name, userId: u.employee_id, department: u.department, email: u.email, role: u.role });
const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
function requireAuth(req, res, next) { if (!req.session.user) return res.status(401).json({ error: 'Please log in first.' }); next(); }
function requireStaff(req, res, next) { if (!req.session.user || !['support','admin'].includes(req.session.user.role)) return res.status(403).json({ error: 'IT Support or Admin permission required.' }); next(); }
function requireAdmin(req, res, next) { if (!req.session.user || req.session.user.role !== 'admin') return res.status(403).json({ error: 'Administrator permission required.' }); next(); }
async function logActivity(conn, ticketId, actorId, action, details) {
  await conn.execute('INSERT INTO activity_logs(ticket_id, actor_id, action, details) VALUES(?,?,?,?)', [ticketId || null, actorId || null, action, details || null]);
}
const ticketSelect = `SELECT t.id, t.ticket_number AS ticketNumber, t.subject, t.description, t.priority, t.status,
 t.request_type AS type, t.category, t.assignment_group AS assignmentGroup, t.sla_due AS slaDue,
 t.created_at AS createdAt, t.updated_at AS updatedAt,
 u.id AS requesterId, u.full_name AS name, u.employee_id AS userId, u.email, u.department,
 t.requester_id AS ownerId, a.full_name AS assignee, t.assignee_id AS assigneeId
 FROM tickets t JOIN users u ON u.id=t.requester_id LEFT JOIN users a ON a.id=t.assignee_id`;

app.get('/api/auth/me', (req,res) => res.json({ user: req.session.user || null }));
app.post('/api/auth/register', asyncRoute(async (req,res) => {
  const { name, userId, department, email, password } = req.body || {};
  if (!name || !userId || !department || !email || !password || String(password).length < 8) return res.status(400).json({ error: 'Complete all fields. Password must be at least 8 characters.' });
  const normalizedEmail = String(email).trim().toLowerCase();
  const hash = await bcrypt.hash(String(password), 12);
  try {
    const [result] = await pool.execute('INSERT INTO users(full_name,employee_id,department,email,password_hash) VALUES(?,?,?,?,?)', [String(name).trim(),String(userId).trim(),String(department),normalizedEmail,hash]);
    const [rows] = await pool.execute('SELECT * FROM users WHERE id=?', [result.insertId]);
    req.session.user = safeUser(rows[0]);
    res.status(201).json({ user: req.session.user });
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Email or Employee ID is already registered.' }); throw e; }
}));
app.post('/api/auth/login', asyncRoute(async (req,res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const [rows] = await pool.execute('SELECT * FROM users WHERE email=? AND is_active=1 LIMIT 1', [email]);
  if (!rows.length || !(await bcrypt.compare(String(req.body.password || ''), rows[0].password_hash))) return res.status(401).json({ error: 'Invalid email or password.' });
  req.session.regenerate(err => { if (err) return res.status(500).json({error:'Could not start session.'}); req.session.user = safeUser(rows[0]); res.json({user:req.session.user}); });
}));
app.post('/api/auth/logout', (req,res) => req.session.destroy(() => { res.clearCookie('itsm.sid'); res.json({ok:true}); }));

app.get('/api/tickets', requireAuth, asyncRoute(async (req,res) => {
  const isStaff = ['support','admin'].includes(req.session.user.role);
  const sql = ticketSelect + (isStaff ? ' ORDER BY t.created_at DESC' : ' WHERE t.requester_id=? ORDER BY t.created_at DESC');
  const [rows] = isStaff ? await pool.query(sql) : await pool.execute(sql, [req.session.user.id]);
  res.json({tickets: rows});
}));
app.post('/api/tickets', requireAuth, asyncRoute(async (req,res) => {
  const {subject,description,priority='medium',type='Incident',category='Other'} = req.body || {};
  if (!subject || !description) return res.status(400).json({error:'Subject and description are required.'});
  if (!['low','medium','high','critical'].includes(priority)) return res.status(400).json({error:'Invalid priority.'});
  const sla = {critical:4,high:8,medium:24,low:72}[priority];
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const number = `INC-${Date.now().toString().slice(-9)}`;
    const [r] = await conn.execute(`INSERT INTO tickets(ticket_number,requester_id,subject,description,priority,request_type,category,sla_due) VALUES(?,?,?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR))`, [number,req.session.user.id,String(subject).trim(),String(description).trim(),priority,type,category,sla]);
    await logActivity(conn,r.insertId,req.session.user.id,'Created',`Priority: ${priority}`);
    await conn.commit(); res.status(201).json({id:r.insertId,ticketNumber:number});
  } catch(e) { await conn.rollback(); throw e; } finally { conn.release(); }
}));
app.patch('/api/tickets/:id', requireAuth, asyncRoute(async (req,res) => {
  const id = Number(req.params.id), user = req.session.user;
  const [found] = await pool.execute('SELECT * FROM tickets WHERE id=?', [id]);
  if (!found.length) return res.status(404).json({error:'Ticket not found.'});
  const t = found[0], staff = ['support','admin'].includes(user.role), own = t.requester_id === user.id;
  if (!staff && !own) return res.status(403).json({error:'You can only edit your own tickets.'});
  const isOwnerClose = !staff && own && req.body.status === 'closed' && Object.keys(req.body).length === 1;
  if (!staff && !isOwnerClose && ['resolved','closed'].includes(t.status)) return res.status(403).json({error:'Resolved or closed tickets cannot be edited.'});
  if (!staff && !isOwnerClose && req.body.status !== undefined) return res.status(403).json({error:'Only IT Support can change ticket status.'});
  if (req.body.status && !['open','in-progress','pending','resolved','closed'].includes(req.body.status)) return res.status(400).json({error:'Invalid status.'});
  if (req.body.priority && !['low','medium','high','critical'].includes(req.body.priority)) return res.status(400).json({error:'Invalid priority.'});
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    if (isOwnerClose) {
      await conn.execute("UPDATE tickets SET status='closed' WHERE id=?",[id]);
      await logActivity(conn,id,user.id,'Closed','Requester closed the ticket');
    }
    if (req.body.subject !== undefined || req.body.description !== undefined || req.body.priority !== undefined || req.body.type !== undefined || req.body.category !== undefined) {
      await conn.execute('UPDATE tickets SET subject=?,description=?,priority=?,request_type=?,category=? WHERE id=?', [req.body.subject ?? t.subject,req.body.description ?? t.description,req.body.priority ?? t.priority,req.body.type ?? t.request_type,req.body.category ?? t.category,id]);
      await logActivity(conn,id,user.id,'Updated','Ticket details updated');
    }
    if (staff && (req.body.status || req.body.assigneeId !== undefined || req.body.assignmentGroup !== undefined || req.body.priority !== undefined)) {
      const status = req.body.status ?? t.status;
      const assigneeId = req.body.assigneeId === '' ? null : (req.body.assigneeId ?? t.assignee_id);
      await conn.execute('UPDATE tickets SET status=?,assignee_id=?,assignment_group=?,priority=? WHERE id=?', [status,assigneeId,req.body.assignmentGroup ?? t.assignment_group,req.body.priority ?? t.priority,id]);
      await logActivity(conn,id,user.id,'IT update',`Status: ${status}; Assignee: ${assigneeId || 'Unassigned'}`);
    }
    await conn.commit(); res.json({ok:true});
  } catch(e) { await conn.rollback(); throw e; } finally { conn.release(); }
}));
app.get('/api/activity', requireAuth, asyncRoute(async (req,res) => {
  const staff = ['support','admin'].includes(req.session.user.role);
  const sql = `SELECT l.id, l.action, l.details, l.created_at AS at, t.ticket_number AS ticketId, t.subject, u.full_name AS byName FROM activity_logs l LEFT JOIN tickets t ON t.id=l.ticket_id LEFT JOIN users u ON u.id=l.actor_id ${staff ? '' : 'WHERE t.requester_id=?'} ORDER BY l.created_at DESC LIMIT 100`;
  const [rows] = staff ? await pool.query(sql) : await pool.execute(sql,[req.session.user.id]); res.json({activity:rows});
}));
app.get('/api/users/support', requireStaff, asyncRoute(async (req,res) => { const [rows]=await pool.query("SELECT id,full_name AS name,role FROM users WHERE role IN ('support','admin') AND is_active=1 ORDER BY full_name"); res.json({users:rows}); }));
app.get('/api/users', requireAdmin, asyncRoute(async (req,res) => { const [rows]=await pool.query('SELECT id,full_name AS name,employee_id AS userId,email,department,role,is_active AS isActive,created_at AS createdAt FROM users ORDER BY created_at DESC'); res.json({users:rows}); }));
app.patch('/api/users/:id/role', requireAdmin, asyncRoute(async (req,res) => { const role=req.body.role; if(!['employee','support','admin'].includes(role)) return res.status(400).json({error:'Invalid role.'}); await pool.execute('UPDATE users SET role=? WHERE id=?',[role,Number(req.params.id)]); res.json({ok:true}); }));
app.get('/api/groups', requireAuth, asyncRoute(async (req,res)=>{const [rows]=await pool.query('SELECT id,name FROM support_groups ORDER BY name');res.json({groups:rows});}));

app.use('/api', (err,req,res,next) => { console.error(err); res.status(500).json({error:'Server error. Check the server console.'}); });
app.get('*', (req,res) => res.sendFile(path.join(__dirname,'public','index.html')));

(async () => { try { await pool.query('SELECT 1'); app.listen(PORT,'0.0.0.0',()=>console.log(`IT Ticketing System running at http://localhost:${PORT}`)); } catch(e) { console.error('Database connection failed:',e.message); process.exit(1); } })();

# IT Ticketing System — Node.js + Express + MySQL

This project converts the browser-only demo into a multi-user web application. The existing dashboard design is retained, while accounts, tickets and activity records are stored centrally in MySQL.

## Requirements
- Windows 10/11
- Node.js 20 LTS or newer
- MySQL 8.x (MySQL Community Server or XAMPP with MySQL/MariaDB)
- Visual Studio Code (recommended)

## 1. Create the database
1. Start MySQL.
2. Open MySQL Workbench or phpMyAdmin.
3. Run all statements in `schema.sql`.

## 2. Configure the application
1. Open this folder in VS Code.
2. Copy `.env.example` and rename the copy to `.env`.
3. Update `DB_USER` and `DB_PASSWORD` to match your local MySQL account.
4. Replace `SESSION_SECRET` with a long random secret.

## 3. Install and run
Open Terminal in the project folder:

```bash
npm install
npm start
```

Then open **http://localhost:3000** in your browser.

For development with automatic restart:

```bash
npm run dev
```

## 4. Create an administrator
1. Register a normal account in the app.
2. In the project terminal, run (replace with the registered email):

```bash
npm run create-admin -- admin@company.com
```

3. Log out and log in again. The account will now have the Admin role.

To grant IT Support instead, run this SQL in MySQL:

```sql
USE itsm_ticketing;
UPDATE users SET role='support' WHERE email='support@company.com';
```

New registrations are always Employee by default. Never allow public registration to choose an elevated role.

## Roles
- **Employee:** create tickets, see their own tickets, edit their own open tickets and close them.
- **IT Support:** see all tickets, assign tickets, update priority/status and activity.
- **Admin:** IT Support permissions plus the ability to manage account roles through the admin API.

## Network access (LAN)
For testing from another PC on the same trusted network, run the server on the host PC and browse to `http://HOST-PC-IP:3000`. Allow inbound TCP port 3000 in Windows Firewall only on the Private network profile. The server binds to `0.0.0.0` for LAN testing.

Do not expose this development deployment to the public internet. For company production use, ask IT/Infrastructure to provide HTTPS, a managed database, backups, restricted network access, a strong session secret, account approval policy, and operational monitoring. Consider adding CSRF protection, rate limiting, email verification/password reset, audit retention, and a reverse proxy before production.

## Notes
- The browser communicates with `/api`; passwords are hashed with bcrypt and sessions are stored in MySQL.
- This version implements registration/login, ticket create/edit/close, employee scoping, IT assignment/status updates, and activity logs.
- Legacy Problem/Change register forms and the old local-only support directory are intentionally hidden/disabled; they have not yet been migrated to MySQL.
- Existing demo tickets in browser LocalStorage are not automatically imported. Export them from the old demo first if you need to retain them.

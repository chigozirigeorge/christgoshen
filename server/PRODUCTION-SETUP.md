# Ebook sales setup

The Express server serves the website, API, and standalone bookstore manager from the same origin (port 4173 locally).

## 1. Configure Supabase

1. In Supabase, open **SQL Editor**, paste and run `supabase-setup.sql`.
2. In **Authentication → Users**, invite/create an admin user with an email and password.
	- Creating the Auth user is separate from the storefront's customer accounts. There is no customer registration flow in this site; the admin user is only for managing books.
3. Copy `.env.example` to `.env` in this folder and fill in the project URL, anon/publishable key, server-only service-role key, and the admin user's exact email in `ADMIN_EMAILS`.
	- `SUPABASE_ANON_KEY` must hold the Supabase **Publishable** key (`sb_publishable_...`).
	- `SUPABASE_SERVICE_ROLE_KEY` must hold the Supabase **Secret** key (`sb_secret_...`). Keep that Secret key only on the server.
	- `SUPABASE_URL` should look like `https://<project-ref>.supabase.co`.
	- `ADMIN_EMAILS` should be an actual address, such as `ADMIN_EMAILS=manager@yourdomain.com`, not an instruction or label.
4. Never put the service-role key in the browser or commit `.env`.
5. Import existing books/media if wanted by running `npm run migrate:supabase` from this folder. It deliberately skips the old demo/test orders and strips example ebook URLs. Do not run it before Supabase SQL setup.

## 2. Configure paid delivery

Set Paystack live secret, callback URL, and currency in `.env`. Configure real SMTP credentials and a sender address accepted by that mail provider. Do not use the example placeholder values. Ebook checkout is intentionally blocked until Supabase, Paystack, and email are configured.

The API readiness endpoint reports missing categories without returning credentials: `http://localhost:4173/api/readiness`.

## 3. Start and upload books

Run `npm start` from this folder, then open the website at `http://localhost:4173`. Open `http://localhost:4173/admin-ebooks` to manage books. Sign in with the Supabase Auth admin user. Add a title, price, description, and format; select the PDF to upload. To replace a PDF later, choose **Replace PDF**. Uploads are restricted to PDF files and stored in the private `ebooks` bucket. Storefront responses never include the private object path; fulfillment emails use a time-limited signed URL.

After uploading, verify `/api/bookstore/books` reports `hasEbook: true` for that book. Make a real low-value end-to-end payment test before advertising sales.

## 4. Production deployment

Deploy the Node server and static website together behind HTTPS as one origin, configure the environment variables in the hosting provider (not only local `.env`), and set the Paystack callback to `https://your-domain/bookstore/success`. The frontend API uses same-origin requests. Use test-mode Paystack credentials and test email delivery first; switch to live credentials only after payment verification, failed-payment, and email-delivery/retry tests pass.

The existing workspace contains only compiled files under `dist/`, not the original React/Vite source. The existing React admin portal cannot be rebuilt/updated from this workspace; `/admin-ebooks` is the provided standalone uploader page.

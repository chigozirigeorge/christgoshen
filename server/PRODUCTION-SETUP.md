# Ebook sales setup

The Express server serves the website, API, admin portal, and ebook uploader from the same origin (port 4173 locally).

## What is needed before a real book sale

- A fresh **Paystack test Secret Key** from Paystack Dashboard → **Settings → API Keys & Webhooks**. Add it locally as `PAYSTACK_TEST_SECRET_KEY` in `server/.env`. The previously exposed live key has been removed; revoke it in Paystack and do not reuse it.
- The real PDF file for each ebook, plus its title, author, description, price in NGN, format, and optional cover image. Sign in at `/admin`, open **Bookstore**, create the listing, then use **Upload / manage PDFs** in that same tab. An ebook listing cannot be bought until its PDF is uploaded.
- A working transactional SMTP account (host, port, username, app password, and verified sender address) so a verified purchase can email the one-time download link. Put these values only in `server/.env`.
- Supabase project URL and server keys, and the SQL tables/bucket below. Keep the Supabase Secret key server-only.
- For deployment, a public HTTPS domain in `PUBLIC_SITE_URL` so Paystack returns to the site's `/bookstore/success` page.

Do not send payment keys, SMTP passwords, or Supabase Secret keys in chat. Enter them directly into the local server `.env` file and rotate any credentials that have already been exposed.

## 1. Configure Supabase

1. In Supabase, open **SQL Editor**, paste and run the current `supabase-setup.sql`. It creates the private ebook bucket, order tables, and one-time download token table/function. Re-run it after pulling updates so the token table/function exists and the ebook bucket allows the configured direct-upload size.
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

Bookstore checkout and the **Give online** page both redirect customers to Paystack; the gallery has no payment flow. In the Paystack Dashboard, activate the merchant account and copy the **Test Secret Key** first into `PAYSTACK_TEST_SECRET_KEY` (or `PAYSTACK_SECRET_KEY`). Use `PAYSTACK_CURRENCY=NGN` for naira. Keep all secret keys server-only. After test transactions pass, use the **Live Secret Key** in `PAYSTACK_LIVE_SECRET_KEY` (or replace the generic key). Set `PUBLIC_SITE_URL` to the canonical HTTPS site origin after deployment, for example `https://your-domain.com`; callbacks return to `/bookstore/success` or `/giving/success` on that same domain. Configure real SMTP credentials and a sender address accepted by that mail provider; email is required for bookstore order receipts/ebook delivery. Book checkout additionally requires Supabase order tables, an uploaded ebook PDF for digital purchases, and working email. Giving requires the Supabase donations table. Do not use example placeholders.

The API readiness endpoint reports missing categories without returning credentials: `http://localhost:4173/api/readiness`.

## 3. Start and upload books

Run `npm start` from this folder, then open the website at `http://localhost:4173`. Sign in at `/admin`, open **Bookstore**, and create the book listing without a download URL. Use **Upload / manage PDFs** in that same Bookstore tab to select the PDF; this opens an inline upload panel and does not leave `/admin`. PDF bytes go directly from the browser to a short-lived signed Supabase Storage upload URL, bypassing Vercel's request-body limit; the app server verifies the stored object before attaching it to the book. The default application limit and bucket setting are 500 MiB (`EBOOK_MAX_UPLOAD_BYTES=524288000`), but Supabase project/plan limits can be lower and must also allow the desired size. To replace a PDF later, choose **Replace PDF** there. Files remain in the private `ebooks` bucket. After verified Paystack payment, the buyer receives a unique single-use link. Redeeming it atomically consumes the token and redirects to a 120-second signed URL for the private PDF.

After uploading, verify `/api/bookstore/books` reports `hasEbook: true` for that book. Make a real low-value end-to-end payment test before advertising sales.

For a PDF already stored on the server machine, you can upload it from the terminal instead:

```sh
cd server
npm run ebook:upload -- <book-id> /absolute/path/to/book.pdf
```

## Cover images

In `/admin`, open **Bookstore**, choose **Upload / manage PDFs**, then use **Upload cover** or **Replace cover** for a listing. Cover images may be JPG, PNG, or WebP and are limited to 10 MB. Covers are displayed publicly on the storefront and are not attached to ebook delivery emails.

The cover bucket is `book-covers` and is configured by `supabase-setup.sql`. Deleting a cover or the full listing requires the admin password.

## Configure Paystack webhooks

In the Paystack Dashboard, open **Settings → API Keys & Webhooks**, enable webhooks, and set:

- Local testing: use a secure tunnel URL such as `https://example.ngrok.app/api/paystack/webhook`
- Production: `https://your-domain.com/api/paystack/webhook`

The server validates the `x-paystack-signature` HMAC with the configured Paystack Secret Key. Webhooks automatically verify and reconcile successful bookstore orders and donations, fulfill paid ebook orders, send confirmation emails, and retry fulfillment safely.

## 4. Production deployment

Deploy the Node server and static website together behind HTTPS as one origin, configure the environment variables in the hosting provider (not only local `.env`), and test same-origin callbacks at `https://your-domain/bookstore/success` and `https://your-domain/giving/success`. The frontend API uses same-origin requests. Use test-mode Paystack credentials and test email delivery first; switch to live credentials only after payment verification, failed-payment, giving, and email-delivery/retry tests pass.

The existing workspace contains only compiled files under `dist/`, not the original React/Vite source. The server adapts the built admin bundle to add the upload panel while preserving the original site theme.

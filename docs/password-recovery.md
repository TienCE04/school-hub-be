# Password recovery

The Android app and web portal request a reset link with `POST /api/auth/forgot-password` and `{ "email": "..." }`. A syntactically valid request always gets the same response whether or not the email belongs to an account. Requests are limited to 5 per 15 minutes per client IP.

The email link opens the public web route `/reset-password?token=...`. The page submits `{ "token": "...", "newPassword": "..." }` to `POST /api/auth/reset-password`. Tokens contain 256 bits of randomness, are stored only as SHA-256 hashes, expire after 30 minutes, and can be consumed once. A successful reset also revokes every refresh token for that account.

## Configuration

1. Create a Resend account and verify the sender domain.
2. Set `RESEND_API_KEY` and `PASSWORD_RESET_EMAIL_FROM` in the backend environment.
3. Set `PASSWORD_RESET_URL` to the deployed web origin followed by `/reset-password`, for example `https://school-hub.example.com/reset-password`.
4. Configure the web host to serve the SPA `index.html` for the `/reset-password` path so email links open the reset page.
5. Apply the database migration before starting the updated backend:

   ```sh
   npx prisma migrate deploy
   ```

The local example URL is `http://localhost:5173/reset-password`. Email delivery is disabled until all three mail settings are supplied. Delivery errors are logged by the backend while the public endpoint retains its generic response.

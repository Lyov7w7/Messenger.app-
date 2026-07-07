# Messenger Python Backend

Run the encrypted chat API:

```bash
npm run backend
```

The backend runs on `http://127.0.0.1:8000`.

It provides Diffie-Hellman parameters, records each user's public key per friend
conversation, and stores only encrypted message envelopes. Message plaintext is
encrypted and decrypted in the browser with AES-GCM through Web Crypto.

Useful endpoints:

- `GET /api/health`
- `GET /api/crypto/params`
- `POST /api/conversations`
- `GET /api/conversations/:id/messages?userId=:userId`
- `POST /api/conversations/:id/messages`

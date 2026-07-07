const API_URL = import.meta.env.VITE_API_URL || "http://127.0.0.1:8000";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64(bytes) {
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary);
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function randomPrivateExponent() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return BigInt(`0x${hex}`) + 2n;
}

function getPrivateExponent(userId, friendId) {
  const key = `dh_private_${userId}_${friendId}`;
  const existing = localStorage.getItem(key);

  if (existing) {
    return BigInt(existing);
  }

  const privateExponent = randomPrivateExponent();
  localStorage.setItem(key, privateExponent.toString());
  return privateExponent;
}

function modPow(base, exponent, modulus) {
  let result = 1n;
  let currentBase = base % modulus;
  let currentExponent = exponent;

  while (currentExponent > 0n) {
    if (currentExponent % 2n === 1n) {
      result = (result * currentBase) % modulus;
    }
    currentExponent /= 2n;
    currentBase = (currentBase * currentBase) % modulus;
  }

  return result;
}

async function request(path, options = {}) {
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options.headers,
    },
  });

  const payload = await response.json();

  if (!response.ok) {
    throw new Error(payload.error || "Secure chat API request failed");
  }

  return payload;
}

async function deriveAesKey(sharedSecret) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(sharedSecret.toString()),
  );

  return crypto.subtle.importKey(
    "raw",
    digest,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}

async function encryptText(key, text) {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);

  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(text),
  );

  return {
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  };
}

async function decryptText(key, envelope) {
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(envelope.iv) },
    key,
    base64ToBytes(envelope.ciphertext),
  );

  return decoder.decode(plaintext);
}

export async function startSecureConversation(userId, friendId) {
  const params = await request("/api/crypto/params");
  const prime = BigInt(params.prime);
  const generator = BigInt(params.generator);
  const privateExponent = getPrivateExponent(userId, friendId);
  const publicKey = modPow(generator, privateExponent, prime);

  const conversation = await request("/api/conversations", {
    method: "POST",
    body: JSON.stringify({
      userId,
      friendId,
      publicKey: publicKey.toString(),
    }),
  });

  const sharedSecret = modPow(BigInt(conversation.peerPublicKey), privateExponent, prime);
  const key = await deriveAesKey(sharedSecret);

  return {
    key,
    userId,
    friendId,
    publicKey: publicKey.toString(),
    conversationId: conversation.conversationId,
    peerReady: conversation.peerReady,
  };
}

export async function sendEncryptedMessage(session, text) {
  const encrypted = await encryptText(session.key, text);

  const payload = await request(`/api/conversations/${session.conversationId}/messages`, {
    method: "POST",
    body: JSON.stringify({
      senderId: session.userId,
      recipientId: session.friendId,
      senderPublicKey: session.publicKey,
      sentAt: Date.now(),
      ...encrypted,
    }),
  });

  return payload.message;
}

export async function fetchEncryptedMessages(session) {
  const payload = await request(
    `/api/conversations/${session.conversationId}/messages?userId=${encodeURIComponent(session.userId)}`,
  );

  return Promise.all(
    payload.messages.map(async (message) => {
      try {
        return {
          ...message,
          text: await decryptText(session.key, message),
          encrypted: true,
        };
      } catch {
        return {
          ...message,
          text: "Unable to decrypt this message",
          encrypted: true,
          decryptError: true,
        };
      }
    }),
  );
}

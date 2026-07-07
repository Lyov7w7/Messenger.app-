from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse
import hashlib
import json
import secrets
import time


HOST = "127.0.0.1"
PORT = 8000
STORE_PATH = Path(__file__).with_name("chat_store.json")

# RFC 3526, 2048-bit MODP Group. The frontend derives AES-GCM keys from
# Diffie-Hellman shared secrets; the backend only stores encrypted envelopes.
DH_PRIME = int(
    "FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD1"
    "29024E088A67CC74020BBEA63B139B22514A08798E3404DD"
    "EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245"
    "E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED"
    "EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3D"
    "C2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F"
    "83655D23DCA3AD961C62F356208552BB9ED529077096966D"
    "670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B"
    "E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9"
    "DE2BCBF6955817183995497CEA956AE515D2261898FA0510"
    "15728E5A8AACAA68FFFFFFFFFFFFFFFF",
    16,
)
DH_GENERATOR = 2


def empty_store():
    return {"conversations": {}}


def load_store():
    if not STORE_PATH.exists():
        return empty_store()

    try:
        return json.loads(STORE_PATH.read_text())
    except json.JSONDecodeError:
        return empty_store()


def save_store(store):
    STORE_PATH.write_text(json.dumps(store, indent=2, sort_keys=True))


def conversation_id_for(user_id, friend_id):
    participants = sorted([str(user_id), str(friend_id)])
    return hashlib.sha256(":".join(participants).encode("utf-8")).hexdigest()[:24]


def make_demo_peer():
    private_key = secrets.randbelow(DH_PRIME - 3) + 2
    public_key = pow(DH_GENERATOR, private_key, DH_PRIME)
    return {
        "privateKey": str(private_key),
        "publicKey": str(public_key),
    }


class JsonHandler(BaseHTTPRequestHandler):
    server_version = "MessengerDH/1.0"

    def log_message(self, fmt, *args):
        print("[%s] %s" % (self.log_date_time_string(), fmt % args))

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)

        if parsed.path == "/api/health":
            return self.respond({"ok": True, "service": "messenger-dh-backend"})

        if parsed.path == "/api/crypto/params":
            return self.respond({"prime": str(DH_PRIME), "generator": str(DH_GENERATOR)})

        if parsed.path.startswith("/api/conversations/") and parsed.path.endswith("/messages"):
            conversation_id = parsed.path.split("/")[3]
            qs = parse_qs(parsed.query)
            user_id = qs.get("userId", [""])[0]
            store = load_store()
            conversation = store["conversations"].get(conversation_id)

            if not conversation:
                return self.respond({"messages": []})

            messages = [
                msg for msg in conversation.get("messages", [])
                if not user_id or user_id in {msg.get("senderId"), msg.get("recipientId")}
            ]
            return self.respond({"messages": messages})

        return self.not_found()

    def do_POST(self):
        parsed = urlparse(self.path)

        if parsed.path == "/api/conversations":
            body = self.read_json()
            user_id = str(body.get("userId", "")).strip()
            friend_id = str(body.get("friendId", "")).strip()
            public_key = str(body.get("publicKey", "")).strip()

            if not user_id or not friend_id or not public_key:
                return self.bad_request("userId, friendId, and publicKey are required")

            store = load_store()
            conversation_id = conversation_id_for(user_id, friend_id)
            conversation = store["conversations"].setdefault(
                conversation_id,
                {
                    "id": conversation_id,
                    "participants": sorted([user_id, friend_id]),
                    "publicKeys": {},
                    "demoPeers": {},
                    "messages": [],
                    "createdAt": int(time.time()),
                },
            )

            conversation["publicKeys"][user_id] = public_key
            peer_public_key = conversation["publicKeys"].get(friend_id)
            peer_ready = peer_public_key is not None

            if not peer_ready:
                demo_peer = conversation["demoPeers"].setdefault(friend_id, make_demo_peer())
                peer_public_key = demo_peer["publicKey"]

            save_store(store)
            return self.respond(
                {
                    "conversationId": conversation_id,
                    "prime": str(DH_PRIME),
                    "generator": str(DH_GENERATOR),
                    "peerPublicKey": peer_public_key,
                    "peerReady": peer_ready,
                },
                status=201,
            )

        if parsed.path.startswith("/api/conversations/") and parsed.path.endswith("/messages"):
            conversation_id = parsed.path.split("/")[3]
            body = self.read_json()
            required = ["senderId", "recipientId", "senderPublicKey", "iv", "ciphertext"]
            missing = [field for field in required if not body.get(field)]

            if missing:
                return self.bad_request(f"Missing fields: {', '.join(missing)}")

            store = load_store()
            conversation = store["conversations"].get(conversation_id)
            if not conversation:
                return self.not_found("Conversation not found")

            message = {
                "id": secrets.token_hex(8),
                "senderId": str(body["senderId"]),
                "recipientId": str(body["recipientId"]),
                "senderPublicKey": str(body["senderPublicKey"]),
                "iv": str(body["iv"]),
                "ciphertext": str(body["ciphertext"]),
                "sentAt": body.get("sentAt") or int(time.time()),
            }
            conversation.setdefault("messages", []).append(message)
            save_store(store)
            return self.respond({"message": message}, status=201)

        return self.not_found()

    def read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length == 0:
            return {}

        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            self.bad_request("Request body must be valid JSON")
            return {}

    def respond(self, payload, status=200):
        data = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def bad_request(self, message):
        self.respond({"error": message}, status=400)

    def not_found(self, message="Not found"):
        self.respond({"error": message}, status=404)


if __name__ == "__main__":
    server = ThreadingHTTPServer((HOST, PORT), JsonHandler)
    print(f"Messenger DH backend running on http://{HOST}:{PORT}")
    server.serve_forever()

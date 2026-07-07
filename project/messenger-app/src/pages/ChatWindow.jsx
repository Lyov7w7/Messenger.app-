import { useEffect, useMemo, useRef, useState } from "react";
import {
  fetchEncryptedMessages,
  sendEncryptedMessage,
  startSecureConversation,
} from "../services/secureChat";
import "../styles/ChatWindow.css";

export default function ChatWindow({ friend, onClose }) {
  const storageKey = `chat_${friend.id}`;
  const currentUser = useMemo(() => {
    return JSON.parse(localStorage.getItem("currentUser")) || {
      id: "guest",
      fullName: "Me",
      username: "guest",
    };
  }, []);
  const userId = String(currentUser.id || currentUser.username || "guest");
  const friendId = String(friend.userId || `friend:${friend.id}`);
  const sessionRef = useRef(null);
  const [messages, setMessages] = useState(() => {
    const saved = localStorage.getItem(storageKey);
    return saved ? JSON.parse(saved) : [{ from: friend.name, text: "Hey!" }];
  });
  const [input, setInput] = useState("");
  const [secureStatus, setSecureStatus] = useState("connecting");

  useEffect(() => {
    let stopped = false;
    let refreshTimer;

    const loadMessages = async (session) => {
      const encryptedMessages = await fetchEncryptedMessages(session);
      if (stopped) return;

      setMessages(
        encryptedMessages.map((message) => ({
          id: message.id,
          from: message.senderId === userId ? "Me" : friend.name,
          text: message.text,
          encrypted: message.encrypted,
          decryptError: message.decryptError,
        })),
      );
    };

    const startSession = async () => {
      try {
        const session = await startSecureConversation(userId, friendId);
        if (stopped) return;

        sessionRef.current = session;
        setSecureStatus(session.peerReady ? "encrypted" : "demo-peer");
        await loadMessages(session);
        refreshTimer = window.setInterval(() => loadMessages(session), 3000);
      } catch {
        if (stopped) return;
        setSecureStatus("offline");
      }
    };

    startSession();

    return () => {
      stopped = true;
      if (refreshTimer) {
        window.clearInterval(refreshTimer);
      }
    };
  }, [friend.id, friend.name, friendId, userId]);

  const saveMessages = (msgs) => {
    localStorage.setItem(storageKey, JSON.stringify(msgs));
  };

  const sendMessage = async () => {
    const text = input.trim();
    if (!text) return;

    if (secureStatus === "offline" || !sessionRef.current) {
      const updated = [...messages, { from: "Me", text }];
      setMessages(updated);
      saveMessages(updated);
      setInput("");
      return;
    }

    const localMessage = { from: "Me", text, encrypted: true };
    setMessages((current) => [...current, localMessage]);
    setInput("");

    try {
      await sendEncryptedMessage(sessionRef.current, text);
      const encryptedMessages = await fetchEncryptedMessages(sessionRef.current);
      setMessages(
        encryptedMessages.map((message) => ({
          id: message.id,
          from: message.senderId === userId ? "Me" : friend.name,
          text: message.text,
          encrypted: message.encrypted,
          decryptError: message.decryptError,
        })),
      );
    } catch {
      setSecureStatus("offline");
      saveMessages([...messages, localMessage]);
    }
  };

  return (
    <div className="chat-window">
      <div className="chat-header">
        <div>
          <span>{friend.name}</span>
          <small className={`chat-secure-status ${secureStatus}`}>
            {secureStatus === "encrypted" && "Encrypted"}
            {secureStatus === "demo-peer" && "Encrypted demo peer"}
            {secureStatus === "connecting" && "Securing..."}
            {secureStatus === "offline" && "Local only"}
          </small>
        </div>
        <button className="chat-close-btn" onClick={onClose}>x</button>
      </div>

      <div className="chat-body">
        {messages.map((m, i) => (
          <div key={i} className={`chat-msg ${m.from === "Me" ? "me" : "them"}`}>
            {m.text}
            {m.encrypted && <span className="chat-lock">encrypted</span>}
          </div>
        ))}
      </div>

      <div className="chat-input-row">
        <input
          type="text"
          placeholder="Type a message…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          className="chat-input"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              sendMessage();
            }
          }}
        />
        <button className="chat-send-btn" onClick={sendMessage}>
          Send
        </button>
      </div>
    </div>
  );
}

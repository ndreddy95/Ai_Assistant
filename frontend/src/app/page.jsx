"use client";

import { useState, useEffect, useRef } from 'react';
import io from 'socket.io-client';
import './home.css';

const socket = io('http://localhost:3001');

export default function Home() {
  const [message, setMessage] = useState('');
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [pendingReminder, setPendingReminder] = useState(null);
  const [isGoogleConnected, setIsGoogleConnected] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);

  // State
  const [isFirstMessage, setIsFirstMessage] = useState(true);
  const inputRef = useRef(null);

  useEffect(() => {
    // Check Google Auth Status
    const checkGoogleStatus = async () => {
      try {
        const res = await fetch('http://localhost:3001/api/auth/status');
        const data = await res.json();
        setIsGoogleConnected(data.connected);
      } catch (err) {
        console.error("Status check failed", err);
      }
    };
    checkGoogleStatus();

    // Handle redirect back from Google OAuth
    const params = new URLSearchParams(window.location.search);
    if (params.get('auth_success') === 'true') {
      setIsGoogleConnected(true);
      setHistory(prev => [...prev, { role: 'assistant', content: 'Google Calendar connected! You can now create calendar events.' }]);
      // Clean the URL
      window.history.replaceState({}, document.title, '/');
    }

    socket.on('reminder_alert', (data) => {
      setHistory(prev => [...prev, { role: 'assistant', content: data.message }]);
    });

    return () => {
      socket.off('reminder_alert');
    };
  }, []);

  const handleGoogleConnect = () => {
    window.location.href = 'http://localhost:3001/api/auth/google';
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!message.trim()) return;

    const userMessage = message;
    setMessage('');

    // Add User Message immediately
    setHistory(prev => [...prev, { role: 'user', content: userMessage }]);
    setLoading(true);

    try {
      // If it's the very first message they send, generate the Daily Briefing first!
      if (isFirstMessage) {
        setIsFirstMessage(false);
        try {
          const briefRes = await fetch('http://localhost:3001/api/briefing');
          if (briefRes.ok) {
            const briefData = await briefRes.json();
            if (briefData.success && briefData.briefing) {
              setHistory(prev => [...prev, { role: 'assistant', content: briefData.briefing }]);
            }
          }
        } catch (briefErr) {
          console.error("Failed to load daily briefing:", briefErr);
        }
      }

      // Proceed to classify their actual message
      const res = await fetch('http://localhost:3001/api/classify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: userMessage })
      });

      const data = await res.json();
      console.log(data);

      setHistory(prev => [...prev, { role: 'assistant', content: data.reply || 'I processed that!' }]);

      // If Google auth is needed, show the auth modal
      if (data.needsAuth) {
        setShowAuthModal(true);
        return;
      }

      // If it's a reminder, open the modal to get the email
      if (data.intentConfig && data.intentConfig.intent === 'create_reminder' && data.intentConfig.dbTime) {
        setPendingReminder({
          task: data.intentConfig.task,
          scheduled_time: data.intentConfig.dbTime
        });
        setIsModalOpen(true);
      }

    } catch (error) {
      console.error(error);
      setHistory(prev => [...prev, { role: 'assistant', content: 'Failed to connect to backend' }]);
    } finally {
      setLoading(false);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  };

  const handleConfirmReminder = async () => {
    if (!email.trim() || !pendingReminder) return;

    try {
      setLoading(true);
      const res = await fetch('http://localhost:3001/api/reminders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...pendingReminder,
          email: email
        })
      });

      if (res.ok) {
        setIsModalOpen(false);
        setPendingReminder(null);
        setHistory(prev => [...prev, { role: 'assistant', content: 'Email confirmed! Your reminder has been set.' }]);
      } else {
        throw new Error('Failed to save reminder');
      }
    } catch (error) {
      console.error(error);
      alert('Error saving reminder with email');
    } finally {
      setLoading(false);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  };

  return (
    <div className="app-container">


      {/* Main Chat Area */}
      <div className="main-content">
        <div className="chat-header">
          <span>AI Assistant</span>
          <a href="/tasks" className="nav-link">Task Manager</a>
        </div>

        <div className="chat-history">
          {history.length === 0 ? (
            <div className="empty-state">

              <h2>Hello</h2>
            </div>
          ) : (
            history.map((msg, idx) => (
              <div key={idx} className={`message-row ${msg.role === 'user' ? 'user-row' : 'assistant-row'}`}>
                <div className={`message-bubble ${msg.role === 'user' ? 'user-bubble' : 'assistant-bubble'}`}>
                  {msg.role === 'user' ? (
                    <p>{msg.content}</p>
                  ) : (
                    <p>{msg.content}</p>
                  )}
                </div>
              </div>
            ))
          )}
          {loading && (
            <div className="message-row assistant-row">
              <div className="message-bubble assistant-bubble">
                <div className="loading-dots">
                  <div></div><div></div><div></div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Input Form */}
        <div className="input-container">
          <form onSubmit={handleSubmit} className="input-wrapper">
            <input
              ref={inputRef}
              type="text"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Message"
              className="chat-input"
              disabled={loading}
              autoFocus
            />
            <button
              type="submit"
              disabled={loading || !message.trim()}
              className="send-btn"
            >
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="22" y1="2" x2="11" y2="13"></line>
                <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
              </svg>
            </button>
          </form>
        </div>
      </div>

      {/* Email Reminder Modal */}
      {isModalOpen && (
        <div className="modal-overlay">
          <div className="modal">
            <h3>Set Email Reminder</h3>
            <p>Please enter your email address to receive this reminder.</p>
            <input
              type="email"
              placeholder="yourname@gmail.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus
            />
            <div className="modal-buttons">
              <button
                className="modal-btn cancel"
                onClick={() => setIsModalOpen(false)}
                disabled={loading}
              >
                Cancel
              </button>
              <button
                className="modal-btn confirm"
                onClick={handleConfirmReminder}
                disabled={loading || !email.includes('@')}
              >
                {loading ? 'Setting...' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Google Calendar Auth Modal */}
      {showAuthModal && (
        <div className="modal-overlay">
          <div className="modal">
            <div className="modal-icon">📅</div>
            <h3>Connect Google Calendar</h3>
            <p>To create calendar events, please connect your Google account. You'll be redirected back here after authentication.</p>
            <div className="modal-buttons">
              <button
                className="modal-btn cancel"
                onClick={() => setShowAuthModal(false)}
              >
                Cancel
              </button>
              <button
                className="modal-btn confirm"
                onClick={handleGoogleConnect}
              >
                Connect Google
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

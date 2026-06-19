"use client";

import { useState, useEffect, useRef } from "react";
import ReactMarkdown from "react-markdown";
import { Send, Plus, Loader2, Menu, X, Sun, Moon, Thermometer, Settings } from "lucide-react";
import styles from "./page.module.css";

const API_BASE = "http://localhost:8000/api";

type Video = {
  id: string;
  title: string;
  summary: string;
};

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

export default function Home() {
  const [userId, setUserId] = useState<string>("");
  const [videos, setVideos] = useState<Video[]>([]);
  const [activeVideo, setActiveVideo] = useState<Video | null>(null);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [warmth, setWarmth] = useState<number>(0);
  
  const [newUrl, setNewUrl] = useState("");
  const [isProcessing, setIsProcessing] = useState(false);
  const [processMessage, setProcessMessage] = useState("");
  
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [isChatting, setIsChatting] = useState(false);
  
  const [selectedModel, setSelectedModel] = useState("llama3.1:8b");
  const [showSettings, setShowSettings] = useState(false);

  // Cloud API Settings
  const [cloudApiKey, setCloudApiKey] = useState("");
  const [cloudModel, setCloudModel] = useState("gemini/gemini-1.5-pro");

  // Load API key from local storage on mount
  useEffect(() => {
    const savedKey = localStorage.getItem("cloud_api_key");
    if (savedKey) setCloudApiKey(savedKey);
    const savedModel = localStorage.getItem("cloud_model");
    if (savedModel) setCloudModel(savedModel);
  }, []);

  const saveCloudSettings = (key: string, model: string) => {
    setCloudApiKey(key);
    setCloudModel(model);
    localStorage.setItem("cloud_api_key", key);
    localStorage.setItem("cloud_model", model);
  };

  const chatEndRef = useRef<HTMLDivElement>(null);

  // Apply theme to body
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  // 1. Fetch default user
  useEffect(() => {
    fetch(`${API_BASE}/users`)
      .then((res) => res.json())
      .then((data) => {
        if (data && data.length > 0) {
          setUserId(data[0].id);
        }
      });
  }, []);

  // 2. Fetch user's videos when userId changes
  useEffect(() => {
    if (!userId) return;
    fetchVideos();
  }, [userId]);

  const fetchVideos = async () => {
    const res = await fetch(`${API_BASE}/users/${userId}/videos`);
    const data = await res.json();
    setVideos(data);
  };

  // 3. Fetch chat history when active video changes
  useEffect(() => {
    if (!userId || !activeVideo) return;
    fetch(`${API_BASE}/users/${userId}/videos/${activeVideo.id}/chat`)
      .then((res) => res.json())
      .then((data) => setChatHistory(data));
  }, [activeVideo, userId]);

  // Scroll to bottom of chat
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatHistory, isChatting]);

  const handleProcessVideo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUrl || !userId) return;

    setIsProcessing(true);
    setProcessMessage("Starting...");
    try {
      const res = await fetch(`${API_BASE}/videos/process`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 
          url: newUrl, 
          user_id: userId,
          cloud_api_key: cloudApiKey || undefined,
          cloud_model_name: cloudApiKey ? cloudModel : undefined
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const videoId = data.video_id;
        
        // Ensure activeVideo is cleared while processing a new one
        setActiveVideo(null);

        // Polling loop
        const interval = setInterval(async () => {
          try {
            const statusRes = await fetch(`${API_BASE}/videos/${videoId}/status`);
            if (statusRes.ok) {
              const statusData = await statusRes.json();
              setProcessMessage(statusData.stage);
              
              if (statusData.status === "completed") {
                clearInterval(interval);
                setProcessMessage("");
                setNewUrl("");
                setIsProcessing(false);
                await fetchVideos();
                
                // Fetch the newly added video to display it
                const vidsRes = await fetch(`${API_BASE}/users/${userId}/videos`);
                const vidsData = await vidsRes.json();
                const newVid = vidsData.find((v: Video) => v.id === videoId);
                if (newVid) {
                   setActiveVideo(newVid);
                }
              } else if (statusData.status === "error") {
                clearInterval(interval);
                setIsProcessing(false);
                alert(statusData.stage);
              }
            }
          } catch (err) {
            console.error("Polling error", err);
          }
        }, 2000);

      } else {
        alert("Failed to start processing.");
        setIsProcessing(false);
        setProcessMessage("");
      }
    } catch (err) {
      console.error(err);
      setIsProcessing(false);
      setProcessMessage("");
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || !activeVideo || !userId) return;

    const userMessage: ChatMessage = { role: "user", content: chatInput };
    setChatHistory((prev) => [...prev, userMessage]);
    setChatInput("");
    setIsChatting(true);

    try {
      const res = await fetch(
        `${API_BASE}/users/${userId}/videos/${activeVideo.id}/chat`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: userMessage.content, model_name: selectedModel }),
        }
      );
      const botMessage = await res.json();
      setChatHistory((prev) => [...prev, botMessage]);
    } catch (err) {
      console.error(err);
    } finally {
      setIsChatting(false);
    }
  };

  return (
    <>
      <div 
        style={{
          position: "fixed",
          top: 0,
          left: 0,
          width: "100vw",
          height: "100vh",
          pointerEvents: "none",
          zIndex: 9999,
          backgroundColor: `rgba(255, 140, 0, ${warmth / 400})`,
          transition: "background-color 0.2s"
        }}
      />
      <div className={styles.layout}>
      {/* Sidebar / Drawer */}
      <div className={`${styles.sidebar} ${!isSidebarOpen ? styles.sidebarCollapsed : ""}`}>
        <div className={styles.header}>
          Video Library
          <button 
            className={styles.toggleSidebarBtn} 
            onClick={() => setIsSidebarOpen(false)} 
            title="Close Sidebar"
          >
            <X size={20} />
          </button>
        </div>
        
        <div className={styles.videoList}>
          {videos.length === 0 ? (
            <div style={{ padding: "20px", color: "#666", textAlign: "center" }}>
              No videos yet. Add one!
            </div>
          ) : (
            videos.map((vid) => (
              <div
                key={vid.id}
                className={`${styles.videoItem} ${
                  activeVideo?.id === vid.id ? styles.videoItemActive : ""
                }`}
                onClick={() => setActiveVideo(vid)}
              >
                {vid.title}
              </div>
            ))
          )}
        </div>
      </div>

      {/* Main Content Area */}
      <div className={styles.main}>
        {/* Top Bar for settings */}
        <div className={styles.topBar}>
          <div>
            {!isSidebarOpen && (
              <button 
                className={styles.toggleSidebarBtn} 
                onClick={() => setIsSidebarOpen(true)}
                title="Open Sidebar"
              >
                <Menu size={20} />
              </button>
            )}
          </div>
          
          <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }} title="Adjust Warmth (Night Light)">
              <Thermometer size={16} color="var(--text-muted)" />
              <input 
                type="range" 
                min="0" 
                max="100" 
                value={warmth} 
                onChange={(e) => setWarmth(Number(e.target.value))}
                className={styles.warmthSlider}
              />
            </div>
            <div style={{ width: "1px", height: "20px", backgroundColor: "var(--border-color)", margin: "0 4px" }} />
            <button 
              className={styles.themeToggle} 
              onClick={() => setShowSettings(!showSettings)}
              title="Settings"
            >
              <Settings size={18} />
            </button>
            <div style={{ width: "1px", height: "20px", backgroundColor: "var(--border-color)", margin: "0 4px" }} />
            <button 
              className={styles.themeToggle} 
              onClick={() => setTheme(theme === "light" ? "dark" : "light")}
              title="Toggle Theme"
            >
              {theme === "light" ? <Moon size={18} /> : <Sun size={18} />}
            </button>
            {activeVideo && (
              <button 
                className={styles.button} 
                style={{ padding: "6px 12px" }}
                onClick={() => setActiveVideo(null)}
                title="New Chat"
              >
                <Plus size={16} /> New Chat
              </button>
            )}
            <select 
              className={styles.modelSelect} 
              value={selectedModel} 
              onChange={(e) => setSelectedModel(e.target.value)}
            >
              <option value="llama3.1:8b">llama3.1:8b</option>
              <option value="qwen2.5:7b">qwen2.5:7b</option>
              <option value="llama3.2:3b">llama3.2:3b</option>
            </select>
          </div>
        </div>

        {!activeVideo ? (
          <div className={styles.centerContainer}>
            {showSettings && (
              <div style={{ width: "100%", maxWidth: "800px", marginBottom: "40px", padding: "20px", backgroundColor: "var(--input-bg)", borderRadius: "12px", border: "1px solid var(--border-color)", boxShadow: "0 4px 12px var(--shadow-color)" }}>
                <h3 style={{ marginBottom: "15px" }}>Global Settings: Cloud Summarization (Optional)</h3>
                <div style={{ fontSize: "0.9rem", color: "var(--text-muted)", marginBottom: "15px" }}>
                  Provide an API key to use powerful cloud models for the initial transcript summarization step. Local models will still be used for all subsequent RAG chats.
                </div>
                <div style={{ display: "flex", gap: "15px" }}>
                  <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "8px" }}>
                    <label style={{ fontSize: "0.9rem", fontWeight: "500" }}>Cloud Model</label>
                    <select className={styles.input} value={cloudModel} onChange={(e) => saveCloudSettings(cloudApiKey, e.target.value)}>
                      <option value="gemini/gemini-1.5-pro">Gemini 1.5 Pro</option>
                      <option value="gemini/gemini-1.5-flash">Gemini 1.5 Flash</option>
                      <option value="gpt-4o">OpenAI GPT-4o</option>
                      <option value="claude-3-5-sonnet-20240620">Claude 3.5 Sonnet</option>
                    </select>
                  </div>
                  <div style={{ flex: 2, display: "flex", flexDirection: "column", gap: "8px" }}>
                    <label style={{ fontSize: "0.9rem", fontWeight: "500" }}>API Key (Saved locally in browser)</label>
                    <input 
                      className={styles.input} 
                      type="password" 
                      value={cloudApiKey} 
                      onChange={(e) => saveCloudSettings(e.target.value, cloudModel)} 
                      placeholder="Paste API Key here..." 
                    />
                  </div>
                </div>
              </div>
            )}
            <div className={styles.welcomeTitle}>Which video shall we dive into today?</div>
            <div className={styles.inputBox}>
              <form className={styles.chatInputArea} onSubmit={handleProcessVideo}>
                <input
                  className={styles.input}
                  type="url"
                  placeholder="Paste YouTube URL here..."
                  value={newUrl}
                  onChange={(e) => setNewUrl(e.target.value)}
                  disabled={isProcessing}
                  required
                />
                <button className={styles.button} type="submit" disabled={isProcessing}>
                  {isProcessing ? <Loader2 size={18} className="animate-spin" /> : <Plus size={18} />}
                </button>
              </form>
              {isProcessing && processMessage && (
                <div className={styles.statusMessage}>
                  <Loader2 size={14} className="animate-spin" />
                  {processMessage}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className={styles.contentArea}>
            <div className={styles.chatContainer}>
              {chatHistory.length === 0 && (
                <div style={{ textAlign: "center", color: "#888", marginTop: "20px" }}>
                  Ask a question about {activeVideo.title}!
                </div>
              )}
              {chatHistory.map((msg, idx) => (
                <div
                  key={idx}
                  className={`${styles.message} ${
                    msg.role === "user" ? styles.userMessage : styles.botMessage
                  }`}
                >
                  <div className={styles.markdown}>
                    <ReactMarkdown>{msg.content}</ReactMarkdown>
                  </div>
                </div>
              ))}
              {isChatting && (
                <div className={`${styles.message} ${styles.botMessage}`}>
                  <Loader2 size={16} className="animate-spin" style={{ display: 'inline-block' }}/> Thinking...
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            <div className={styles.inputWrapper}>
              <div className={styles.inputBox}>
                <form className={styles.chatInputArea} onSubmit={handleSendMessage}>
                  <input
                    className={styles.input}
                    type="text"
                    placeholder="Ask about the video..."
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    disabled={isChatting}
                  />
                  <button className={styles.button} type="submit" disabled={isChatting || !chatInput.trim()}>
                    <Send size={18} />
                  </button>
                </form>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
    </>
  );
}
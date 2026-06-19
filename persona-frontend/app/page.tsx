"use client";

import { useState, useEffect, useRef } from "react";
import ReactMarkdown from "react-markdown";
import { Send, Plus, Loader2, Menu, X, Sun, Moon, Thermometer, Mic, FileText, Video as VideoIcon, Settings, Trash2 } from "lucide-react";
import styles from "./page.module.css";

const API_BASE = "http://localhost:8001/api";

type Persona = {
  id: string;
  name: string;
  description: string;
  system_prompt: string;
};

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
  audio_url?: string;
};

export default function Home() {
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [activePersona, setActivePersona] = useState<Persona | null>(null);
  const [view, setView] = useState<"chat" | "admin">("chat");
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [warmth, setWarmth] = useState<number>(0);

  // Chat State
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [isChatting, setIsChatting] = useState(false);
  const [selectedModel, setSelectedModel] = useState("llama3.1:8b");
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Admin State
  const [showSettings, setShowSettings] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createDesc, setCreateDesc] = useState("");
  const [createPrompt, setCreatePrompt] = useState("");
  const [createStatus, setCreateStatus] = useState("");

  const [voiceUrl, setVoiceUrl] = useState("");
  const [voiceStart, setVoiceStart] = useState("00:00");
  const [voiceDuration, setVoiceDuration] = useState(3);
  const [voiceStatus, setVoiceStatus] = useState("");

  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfStatus, setPdfStatus] = useState("");

  const [vidUrl, setVidUrl] = useState("");
  const [vidStatus, setVidStatus] = useState("");

  const [personaSources, setPersonaSources] = useState<any[]>([]);

  // Cloud API Settings
  const [cloudApiKey, setCloudApiKey] = useState("");
  const [cloudModel, setCloudModel] = useState("gemini/gemini-1.5-pro");

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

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

  useEffect(() => {
    fetchPersonas();
  }, []);

  const fetchSources = async (id: string) => {
    try {
      const res = await fetch(`${API_BASE}/personas/${id}/sources`);
      const data = await res.json();
      setPersonaSources(data);
    } catch (err) {
      console.error(err);
    }
  };

  useEffect(() => {
    if (activePersona) {
      setChatHistory([]);
      setCreateName(activePersona.name);
      setCreateDesc(activePersona.description || "");
      setCreatePrompt(activePersona.system_prompt);
      
      // Fetch sources
      fetchSources(activePersona.id);
    } else {
      setCreateName("");
      setCreateDesc("");
      setCreatePrompt("");
      setPersonaSources([]);
    }
  }, [activePersona]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatHistory, isChatting]);

  const fetchPersonas = async () => {
    try {
      const res = await fetch(`${API_BASE}/personas`);
      const data = await res.json();
      setPersonas(data);
    } catch (err) {
      console.error(err);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || !activePersona) return;

    const userMessage: ChatMessage = { role: "user", content: chatInput };
    setChatHistory((prev) => [...prev, userMessage]);
    setChatInput("");
    setIsChatting(true);

    try {
      const res = await fetch(`${API_BASE}/personas/${activePersona.id}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: userMessage.content, model_name: selectedModel }),
      });
      const botMessage = await res.json();
      setChatHistory((prev) => [...prev, botMessage]);
    } catch (err) {
      console.error(err);
    } finally {
      setIsChatting(false);
    }
  };

  // Admin Handlers
  const handleCreatePersona = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateStatus(activePersona ? "Saving..." : "Creating...");
    try {
      const url = activePersona ? `${API_BASE}/personas/${activePersona.id}` : `${API_BASE}/personas`;
      const method = activePersona ? "PUT" : "POST";
      
      const res = await fetch(url, {
        method: method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: createName, description: createDesc, system_prompt: createPrompt }),
      });
      if (res.ok) {
        setCreateStatus(activePersona ? "Saved successfully!" : "Created successfully!");
        const newPersona = await res.json();
        fetchPersonas();
        setActivePersona(newPersona);
      } else {
        setCreateStatus("Error saving persona.");
      }
    } catch {
      setCreateStatus("Error saving persona.");
    }
  };

  const handleExtractVoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePersona) return;
    setVoiceStatus("Extracting... (this takes a moment)");
    try {
      const res = await fetch(`${API_BASE}/personas/${activePersona.id}/voice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ youtube_url: voiceUrl, start_time: voiceStart, duration: voiceDuration }),
      });
      if (res.ok) {
        setVoiceStatus("Voice extracted and transcribed successfully!");
        setVoiceUrl("");
      } else {
        setVoiceStatus("Failed to extract voice.");
      }
    } catch {
      setVoiceStatus("Failed to extract voice.");
    }
  };

  const handleUploadDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePersona || !pdfFile) return;
    
    const isEpub = pdfFile.name.toLowerCase().endsWith('.epub');
    const endpointType = isEpub ? 'epub' : 'pdf';
    
    setPdfStatus(`Uploading and parsing ${endpointType.toUpperCase()} to Markdown...`);
    
    const formData = new FormData();
    formData.append("file", pdfFile);
    try {
      const res = await fetch(`${API_BASE}/personas/${activePersona.id}/${endpointType}`, {
        method: "POST",
        body: formData,
      });
      if (res.ok) {
        setPdfStatus(`${endpointType.toUpperCase()} ingested successfully!`);
        setPdfFile(null);
        fetchSources(activePersona.id);
      } else {
        setPdfStatus(`Failed to upload ${endpointType.toUpperCase()}.`);
      }
    } catch {
      setPdfStatus(`Failed to upload ${endpointType.toUpperCase()}.`);
    }
  };

  const handleLinkVideo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePersona) return;
    setVidStatus("Linking video(s)... (Processing in background)");
    
    // Split by comma or newline, remove empty strings
    const urls = vidUrl.split(/[\n,]+/).map(url => url.trim()).filter(url => url.length > 0);
    
    if (urls.length === 0) {
      setVidStatus("Please enter at least one valid URL.");
      return;
    }

    try {
      const res = await fetch(`${API_BASE}/personas/${activePersona.id}/video`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 
          youtube_urls: urls,
          cloud_api_key: cloudApiKey || undefined,
          cloud_model_name: cloudApiKey ? cloudModel : undefined
        }),
      });
      if (res.ok) {
        setVidStatus("Video(s) queued for processing!");
        setVidUrl("");
      } else {
        setVidStatus("Failed to link video(s).");
      }
    } catch {
      setVidStatus("Failed to link video(s).");
    }
  };

  const handleDeletePersona = async (id: string) => {
    if (!confirm("Are you sure you want to delete this persona?")) return;
    try {
      const res = await fetch(`${API_BASE}/personas/${id}`, { method: "DELETE" });
      if (res.ok) {
        if (activePersona?.id === id) {
          setActivePersona(null);
          setView("chat");
        }
        fetchPersonas();
      } else {
        alert("Failed to delete persona.");
      }
    } catch {
      alert("Failed to delete persona.");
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
        {/* Sidebar */}
        <div className={`${styles.sidebar} ${!isSidebarOpen ? styles.sidebarCollapsed : ""}`}>
          <div className={styles.header}>
            Personas
            <button className={styles.iconButton} onClick={() => setIsSidebarOpen(false)} title="Close Sidebar">
              <X size={20} />
            </button>
          </div>
          <div className={styles.personaList}>
            {personas.filter(p => p.voice_sample_path).length === 0 ? (
              <div style={{ padding: "20px", color: "var(--text-muted)", textAlign: "center", fontSize: "0.9rem" }}>
                No completed personas yet. Create one in the Admin Dashboard!
              </div>
            ) : (
              personas.filter(p => p.voice_sample_path).map((p) => (
                <div
                  key={p.id}
                  className={`${styles.personaItem} ${activePersona?.id === p.id ? styles.personaItemActive : ""}`}
                  onClick={() => { setActivePersona(p); setView("chat"); }}
                >
                  <div style={{ width: "32px", height: "32px", borderRadius: "50%", backgroundColor: "var(--border-color)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                    {p.name.charAt(0)}
                  </div>
                  {p.name}
                </div>
              ))
            )}
          </div>
          <div style={{ padding: "20px", borderTop: "1px solid var(--border-color)" }}>
            <button 
              className={styles.button} 
              style={{ width: "100%" }} 
              onClick={() => { setView("admin"); setActivePersona(null); }}
            >
              <Settings size={18} /> Admin Dashboard
            </button>
          </div>
        </div>

        {/* Main Area */}
        <div className={styles.main}>
          <div className={styles.topBar}>
            <div>
              {!isSidebarOpen && (
                <button className={styles.iconButton} onClick={() => setIsSidebarOpen(true)} title="Open Sidebar">
                  <Menu size={20} />
                </button>
              )}
            </div>
            <div style={{ display: "flex", gap: "12px", alignItems: "center" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "6px" }} title="Adjust Warmth (Night Light)">
                <Thermometer size={16} color="var(--text-muted)" />
                <input type="range" min="0" max="100" value={warmth} onChange={(e) => setWarmth(Number(e.target.value))} className={styles.warmthSlider} />
              </div>
              <div style={{ width: "1px", height: "20px", backgroundColor: "var(--border-color)", margin: "0 4px" }} />
              <button className={styles.iconButton} onClick={() => setTheme(theme === "light" ? "dark" : "light")} title="Toggle Theme">
                {theme === "light" ? <Moon size={18} /> : <Sun size={18} />}
              </button>
              <button className={styles.iconButton} onClick={() => setShowSettings(!showSettings)} title="Toggle Settings">
                <Settings size={18} />
              </button>
              {view === "chat" && (
                <select className={styles.modelSelect} value={selectedModel} onChange={(e) => setSelectedModel(e.target.value)}>
                  <option value="llama3.1:8b">llama3.1:8b</option>
                  <option value="qwen2.5:7b">qwen2.5:7b</option>
                </select>
              )}
            </div>
          </div>

          {showSettings && (
            <div style={{ position: "absolute", top: "70px", right: "20px", zIndex: 50, width: "100%", maxWidth: "600px", padding: "20px", backgroundColor: "var(--input-bg)", borderRadius: "12px", border: "1px solid var(--border-color)", boxShadow: "0 4px 12px var(--shadow-color)" }}>
              <h3 style={{ marginBottom: "15px", color: "var(--text-color)" }}>Global Settings: Cloud Summarization (Optional)</h3>
              <div style={{ fontSize: "0.9rem", color: "var(--text-muted)", marginBottom: "15px" }}>
                Provide an API key to use powerful cloud models for the initial massive transcript summarization step. Local models will still be used for all subsequent RAG chats to ensure privacy.
              </div>
              <div style={{ display: "flex", gap: "15px" }}>
                <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "8px" }}>
                  <label style={{ fontSize: "0.9rem", fontWeight: "500", color: "var(--text-color)" }}>Cloud Model</label>
                  <select className={styles.input} value={cloudModel} onChange={(e) => saveCloudSettings(cloudApiKey, e.target.value)}>
                    <option value="gemini/gemini-1.5-pro">Gemini 1.5 Pro</option>
                    <option value="gemini/gemini-1.5-flash">Gemini 1.5 Flash</option>
                    <option value="gpt-4o">OpenAI GPT-4o</option>
                    <option value="claude-3-5-sonnet-20240620">Claude 3.5 Sonnet</option>
                  </select>
                </div>
                <div style={{ flex: 2, display: "flex", flexDirection: "column", gap: "8px" }}>
                  <label style={{ fontSize: "0.9rem", fontWeight: "500", color: "var(--text-color)" }}>API Key (Saved locally in browser)</label>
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

          {view === "admin" ? (
            <div className={styles.adminDashboard}>
              <div className={styles.adminContainer}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "20px" }}>
                  <div className={styles.adminTitle} style={{ marginBottom: 0 }}>Admin Dashboard</div>
                  <button 
                    className={styles.iconButton} 
                    onClick={() => setView("chat")} 
                    title="Close Admin Dashboard"
                  >
                    <X size={24} />
                  </button>
                </div>
                
                {/* Progress Indicator */}
                <div style={{ display: "flex", alignItems: "center", marginBottom: "30px", backgroundColor: "var(--bg-color)", padding: "12px 20px", borderRadius: "8px", border: "1px solid var(--border-color)" }}>
                  <div style={{ flex: 1, textAlign: "center", fontWeight: !activePersona ? "600" : "400", color: !activePersona ? "var(--primary-color)" : "var(--text-muted)" }}>
                    Step 1: Create Profile
                  </div>
                  <div style={{ width: "40px", height: "2px", backgroundColor: "var(--border-color)" }}></div>
                  <div style={{ flex: 1, textAlign: "center", fontWeight: activePersona ? "600" : "400", color: activePersona ? "var(--primary-color)" : "var(--text-muted)" }}>
                    Step 2: Add Knowledge & Voice
                  </div>
                </div>

                {/* Create Persona */}
                <div className={styles.adminSection}>
                  <div className={styles.adminSectionTitle}>1. {activePersona ? "Edit Persona" : "Create New Persona"}</div>
                  <form onSubmit={handleCreatePersona}>
                    <div className={styles.formGroup}>
                      <label className={styles.label}>Name</label>
                      <input className={styles.input} required value={createName} onChange={(e) => setCreateName(e.target.value)} placeholder="e.g. Jordan Peterson" />
                    </div>
                    <div className={styles.formGroup}>
                      <label className={styles.label}>Description</label>
                      <input className={styles.input} value={createDesc} onChange={(e) => setCreateDesc(e.target.value)} placeholder="e.g. Clinical Psychologist" />
                    </div>
                    <div className={styles.formGroup}>
                      <label className={styles.label}>System Prompt</label>
                      <textarea className={styles.textarea} required value={createPrompt} onChange={(e) => setCreatePrompt(e.target.value)} placeholder="You are Jordan Peterson. Speak using high vocabulary..." />
                    </div>
                    <button className={styles.button} type="submit" disabled={createStatus === "Creating..." || createStatus === "Saving..."}>{activePersona ? "Save Changes" : "Create Persona"}</button>
                    {createStatus && <div className={styles.statusMessage}>{createStatus}</div>}
                  </form>
                </div>

                {/* Manage Active Persona */}
                {activePersona ? (
                  <>
                    <div style={{ padding: "10px", backgroundColor: "var(--active-bg)", color: "var(--primary-color)", borderRadius: "6px", marginBottom: "20px", fontWeight: "600" }}>
                      Currently Editing: {activePersona.name}
                    </div>
                    
                    {/* Display Attached Sources */}
                    <div className={styles.adminSection}>
                      <div className={styles.adminSectionTitle}>Attached Resources</div>
                      {personaSources.length === 0 ? (
                        <div style={{ color: "var(--text-muted)", fontStyle: "italic", fontSize: "0.9rem" }}>No resources attached yet.</div>
                      ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                          {personaSources.map(s => (
                            <div key={s.id} style={{ display: "flex", alignItems: "center", gap: "8px", padding: "8px 12px", backgroundColor: "var(--bg-color)", border: "1px solid var(--border-color)", borderRadius: "6px", fontSize: "0.85rem", color: "var(--text-muted)" }}>
                              {s.source_type === "video" ? <VideoIcon size={14} /> : s.source_type === "pdf" ? <FileText size={14} /> : <FileText size={14} />}
                              <span style={{ color: "var(--text-color)" }}>{s.title}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Earmark Voice */}
                    <div className={styles.adminSection}>
                      <div className={styles.adminSectionTitle}>2. Earmark Voice Sample</div>
                      <form onSubmit={handleExtractVoice}>
                        <div className={styles.formGroup}>
                          <label className={styles.label}>YouTube URL</label>
                          <input className={styles.input} type="url" required value={voiceUrl} onChange={(e) => setVoiceUrl(e.target.value)} placeholder="https://youtube.com/watch?v=..." />
                        </div>
                        <div className={styles.flexRow}>
                          <div className={styles.formGroup} style={{ flex: 1 }}>
                            <label className={styles.label}>Start Time (MM:SS)</label>
                            <input className={styles.input} required value={voiceStart} onChange={(e) => setVoiceStart(e.target.value)} placeholder="01:23" />
                          </div>
                          <div className={styles.formGroup} style={{ flex: 1 }}>
                            <label className={styles.label}>Duration (secs - Max 4 for NeuTTS)</label>
                            <input className={styles.input} type="number" required max="5" value={voiceDuration} onChange={(e) => setVoiceDuration(Number(e.target.value))} placeholder="3" />
                          </div>
                        </div>
                        <button className={styles.button} type="submit" disabled={voiceStatus.includes("Extracting")}><Mic size={16}/> Extract Voice</button>
                        {voiceStatus && <div className={styles.statusMessage}>{voiceStatus}</div>}
                      </form>
                    </div>

                    {/* Upload PDF/EPUB */}
                    <div className={styles.adminSection}>
                      <div className={styles.adminSectionTitle}>3. Ingest Book/Article (PDF / EPUB)</div>
                      <form onSubmit={handleUploadDocument}>
                        <div className={styles.formGroup}>
                          <input className={styles.fileInput} type="file" accept=".pdf,.epub" required onChange={(e) => setPdfFile(e.target.files?.[0] || null)} />
                        </div>
                        <button className={styles.button} type="submit" disabled={pdfStatus.includes("Uploading")}><FileText size={16}/> Upload & Parse Document</button>
                        {pdfStatus && <div className={styles.statusMessage}>{pdfStatus}</div>}
                      </form>
                    </div>

                    {/* Link Video */}
                    <div className={styles.adminSection}>
                      <div className={styles.adminSectionTitle}>4. Ingest Podcast/Video</div>
                      <form onSubmit={handleLinkVideo}>
                        <div className={styles.formGroup}>
                          <label className={styles.label}>YouTube URLs (Comma or newline separated)</label>
                          <textarea className={styles.textarea} required value={vidUrl} onChange={(e) => setVidUrl(e.target.value)} placeholder="https://youtube.com/watch?v=...&#10;https://youtube.com/watch?v=..." style={{ minHeight: "80px" }} />
                        </div>
                        <button className={styles.button} type="submit" disabled={vidStatus.includes("Linking")}><VideoIcon size={16}/> Process Video(s)</button>
                        {vidStatus && <div className={styles.statusMessage}>{vidStatus}</div>}
                      </form>
                    </div>

                    <div style={{ marginTop: "40px", borderTop: "1px solid var(--danger-color)", paddingTop: "20px" }}>
                      <div className={styles.adminSectionTitle} style={{ color: "var(--danger-color)" }}>Danger Zone</div>
                      <button 
                        className={styles.button} 
                        style={{ backgroundColor: "var(--danger-color)" }}
                        onClick={() => handleDeletePersona(activePersona.id)}
                      >
                        <Trash2 size={16}/> Delete Persona
                      </button>
                    </div>
                  </>
                ) : (
                  <div className={styles.adminSection}>
                    <div className={styles.adminSectionTitle}>Manage Existing Personas</div>
                    {personas.length === 0 ? (
                      <div style={{ color: "var(--text-muted)", fontStyle: "italic" }}>No personas exist yet. Create one above!</div>
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                        {personas.map(p => (
                          <div key={p.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px", backgroundColor: "var(--hover-bg)", borderRadius: "6px" }}>
                            <div>
                              <strong>{p.name}</strong>
                              <div style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>{p.description || "No description"}</div>
                            </div>
                            <div style={{ display: "flex", gap: "10px" }}>
                              <button className={styles.button} style={{ padding: "6px 12px" }} onClick={() => setActivePersona(p)}>
                                Edit
                              </button>
                              <button className={styles.button} style={{ padding: "6px 12px", backgroundColor: "var(--danger-color)" }} onClick={() => handleDeletePersona(p.id)}>
                                <Trash2 size={16}/>
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className={styles.contentArea}>
              {!activePersona ? (
                <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)" }}>
                  Select a persona from the sidebar to start chatting.
                </div>
              ) : (
                <>
                  <div className={styles.chatContainer}>
                    {chatHistory.length === 0 && (
                      <div style={{ textAlign: "center", color: "var(--text-muted)", marginTop: "20px" }}>
                        Ask {activePersona.name} a question based on their books and podcasts!
                      </div>
                    )}
                    {chatHistory.map((msg, idx) => (
                      <div key={idx} className={`${styles.messageRow} ${msg.role === "user" ? styles.messageRowUser : styles.messageRowBot}`}>
                        <div className={`${styles.message} ${msg.role === "user" ? styles.userMessage : styles.botMessage}`}>
                          <div className={styles.markdown}>
                            <ReactMarkdown>{msg.content}</ReactMarkdown>
                          </div>
                        </div>
                        {msg.audio_url && (
                          <audio controls src={msg.audio_url} className={styles.audioPlayer} />
                        )}
                      </div>
                    ))}
                    {isChatting && (
                      <div className={`${styles.messageRow} ${styles.messageRowBot}`}>
                        <div className={`${styles.message} ${styles.botMessage}`}>
                          <Loader2 size={16} className="animate-spin" style={{ display: 'inline-block' }}/> {activePersona.name} is thinking and speaking...
                        </div>
                      </div>
                    )}
                    <div ref={chatEndRef} />
                  </div>

                  <div className={styles.inputWrapper}>
                    <div className={styles.inputBox}>
                      <form className={styles.chatInputArea} onSubmit={handleSendMessage}>
                        <input
                          className={styles.chatInput}
                          type="text"
                          placeholder={`Message ${activePersona.name}...`}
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
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
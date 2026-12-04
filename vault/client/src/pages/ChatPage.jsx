import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useLocation, useNavigate, Link } from 'react-router-dom';
import { useChat } from '../hooks/useChat';
import { useVoice, LOCAL_CLONE_VOICE_URI, LOCAL_CLONE_VOICE_LABEL } from '../hooks/useVoice';
import { useFileAttachment } from '../hooks/useFileAttachment';
import { useUrlAttachment } from '../hooks/useUrlAttachment';
import useProjectStore from '../store/projectStore';
import useSettingsStore from '../store/settingsStore';
import useAuthStore from '../store/authStore';
import api from '../utils/apiClient';
import { useIcon } from '../providers/IconProvider';
import MessageBubble from '../components/MessageBubble';
import AtMentionDropdown from '../components/AtMentionDropdown';
import ExportMenu from '../components/ExportMenu';
import ChatFileBar from '../components/ChatFileBar';
import ChatFilePicker from '../components/ChatFilePicker';
import UrlBar from '../components/UrlBar';
import ArtifactPanel from '../components/ArtifactPanel';
import ProjectFilesPanel from '../components/ProjectFilesPanel';
import FollowUpChips from '../components/FollowUpChips';
import { downloadChatMd } from '../utils/exportMd';
import { calcCost, formatCost, formatTokens } from '../utils/pricing';
import { useModels } from '../hooks/useModels';
import SelectionToolbar from '../components/SelectionToolbar';
import useToastStore from '../store/toastStore';
import OverflowMenu from '../components/OverflowMenu';
import ConfirmModal from '../components/ConfirmModal';
import ModelAdvisorModal from '../components/ModelAdvisorModal';
import CheckinModal from '../components/mood/CheckinModal';
import { DEFAULT_FEATURE_ACCESS } from '../utils/featureAccess';
import { formatSessionLabel } from '../utils/sessionDisplay';
import { openRecentSession } from '../utils/chatNavigation';
import { offerUndo } from '../utils/binUndo';
import { replyToNote, chatToNote } from '../utils/chatToNote.mjs';
import Dialog from '../components/Dialog';
import Tooltip from '../components/Tooltip';
import ToolSidebar from '../components/ToolSidebar';
import ToolInfoModal, { useToolInfoModal } from '../components/ToolInfoModal';
import { VoiceInputProvider } from '../components/voiceInput/VoiceInput';
import ChatTutorChat from './chat/ChatTutorChat';
import { CHAT_TOOLS, GROUPS as CHAT_GROUPS, GROUP_TIPS as CHAT_GROUP_TIPS, TOOL_TIPS as CHAT_TOOL_TIPS, HOW_IT_WORKS as CHAT_HOW_IT_WORKS, GUIDE_TOOLS as CHAT_GUIDE_TOOLS } from './chat/chatTools.mjs';
import { startChatTour } from '../utils/tours/chatTour';

const EMOTION_COLOURS = {
  joy: '#C9A84C', trust: '#6B9E70', fear: '#507A60', surprise: '#6B97B5',
  sadness: '#5B6FAD', disgust: '#8A5C8A', anger: '#A85C5C', anticipation: '#C48B3C',
};

const TEMPERATURES = [
  { label: 'Precise', value: 0.2, desc: 'Focused, deterministic' },
  { label: 'Balanced', value: 0.7, desc: 'Default' },
  { label: 'Creative', value: 1.0, desc: 'Varied, imaginative' },
];

function providerForModel(modelId, models = []) {
  const configured = models.find((model) => model.id === modelId)?.provider;
  if (configured) return configured;
  if (modelId?.startsWith('ollama:')) return 'ollama';
  if (modelId?.startsWith('gemini-')) return 'gemini';
  if (modelId?.startsWith('deepseek-')) return 'deepseek';
  return 'anthropic';
}

function providerKeyName(provider) {
  if (provider === 'gemini') return 'GEMINI_API_KEY';
  if (provider === 'deepseek') return 'DEEPSEEK_API_KEY';
  if (provider === 'ollama') return 'Local Ollama';
  return 'ANTHROPIC_API_KEY';
}

function providerLabel(provider) {
  if (provider === 'gemini') return 'Gemini';
  if (provider === 'deepseek') return 'DeepSeek';
  if (provider === 'ollama') return 'Ollama';
  return 'Anthropic';
}

function providerMissingHint(provider) {
  if (provider === 'ollama') return 'Start Ollama locally and confirm the selected model is installed.';
  return `Add ${providerKeyName(provider)} to your Railway environment variables.`;
}

// Memoised message list — only re-renders when messages, streaming state, or actions change,
// not when the user types in the input field.
const MemoMessageList = React.memo(function MemoMessageList({
  messages, isStreaming, isAiSearching, sessionId,
  suggestions, onDelete, onBranch, onBranchResponse, onOpenArtifact, onSuggestionSelect, onBranchFollowup, canBranch, isBranching,
  messagesEndRef, bookmarkedMap, onToggleBookmark, onSaveToNotes,
  isTTSAvailable, isSpeaking, isGeneratingSpeech, isPaused, speakingId, speak, pauseSpeaking, resumeSpeaking, stopSpeaking,
  wideChat, chatVisualCards, chatFigures,
}) {
  const getIcon = useIcon();
  const widthClass = wideChat ? 'max-w-[80%] mx-auto' : 'max-w-3xl mx-auto';
  return (
    <div className={`${widthClass} px-4 py-6`}>
      {messages.map((msg, i) => {
        const isLastAssistant = msg.role === 'assistant' && i === messages.length - 1;
        const speechId = msg.id || `${sessionId || 'chat'}:${i}`;
        const isThisSpeaking = isTTSAvailable && speakingId === speechId && (isSpeaking || isGeneratingSpeech);
        return (
          <div key={i}>
            <MessageBubble
              message={msg}
              messageIndex={i}
              onDelete={!isStreaming ? onDelete : undefined}
              pairAvailable={msg.role === 'user' ? messages[i + 1]?.role === 'assistant' : messages[i - 1]?.role === 'user'}
              onOpenArtifact={msg.role === 'assistant' ? onOpenArtifact : undefined}
              onBranch={msg.role === 'user' && !!sessionId && !isStreaming ? onBranch : undefined}
              onBranchResponse={isLastAssistant && !!sessionId && !isStreaming ? () => onBranchResponse(i, msg) : undefined}
              searching={isLastAssistant && isAiSearching}
              bookmarked={msg.id ? !!bookmarkedMap[msg.id] : false}
              onToggleBookmark={onToggleBookmark}
              onSaveToNotes={msg.role === 'assistant' && msg.content && !(isLastAssistant && isStreaming) ? onSaveToNotes : undefined}
              isLatest={isLastAssistant}
              isSpeaking={isThisSpeaking && isSpeaking}
              isGeneratingSpeech={isThisSpeaking && isGeneratingSpeech}
              isPaused={isThisSpeaking ? isPaused : false}
              onSpeak={isTTSAvailable && msg.role === 'assistant' ? () => speak(msg.content, speechId) : undefined}
              onPause={isThisSpeaking && isSpeaking ? pauseSpeaking : undefined}
              onResume={isThisSpeaking && isSpeaking ? resumeSpeaking : undefined}
              onStop={isThisSpeaking ? stopSpeaking : undefined}
              chatVisualCards={chatVisualCards}
              chatFigures={chatFigures}
              streaming={isLastAssistant && isStreaming}
            />
            {isLastAssistant && !isStreaming && (
              <FollowUpChips
                suggestions={suggestions}
                onSelect={onSuggestionSelect}
                onBranch={onBranchFollowup}
                canBranch={canBranch}
                isBranching={isBranching}
              />
            )}
          </div>
        );
      })}
      <div ref={messagesEndRef} />
    </div>
  );
});

function ChatPage({ general = false }) {
  const { id: projectIdParam } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const isAdmin = !!user?.isAdmin;
  const [featureAccess, setFeatureAccess] = useState({ ...DEFAULT_FEATURE_ACCESS });
  const canSelectModel = isAdmin || featureAccess.memberModelSelection !== false;
  const { activeProjectId, projects, setActive, fetchProjects } = useProjectStore();
  const projectId = general ? null : (projectIdParam ? Number(projectIdParam) : activeProjectId);
  const addToast = useToastStore((st) => st.addToast);

  const { messages, isStreaming, isSearching: isAiSearching, sessionId, sessionUsage, sendMessage, stopStreaming, loadHistory, clearMessages, deleteMessagePair, deleteMessages, streamError, clearStreamError, ragFallbackActive } = useChat({ projectId });
  const { models: MODELS, defaultModel } = useModels();
  const { isSTTAvailable, isLocalSTTAvailable, isTTSAvailable, isLocalCloneConfigured, isLocalVoiceAvailable, isGeneratingSpeech, isListening, transcript, interimText, voiceError, speechStatus, isTranscribing, isSpeaking, isPaused, speakingId, voices, selectedVoiceURI, setSelectedVoiceURI, startListening, stopListening, speak, pauseSpeaking, resumeSpeaking, stopSpeaking, clearVoiceError } = useVoice();
  const { attachments, uploading, error: attachError, uploadAndAttach, attachExisting, remove: removeAttachment, clear: clearAttachments } = useFileAttachment(projectId);
  const { urlAttachments, addUrl, addManual: addManualAttachment, remove: removeUrl, clear: clearUrls } = useUrlAttachment();
  const getIcon = useIcon();

  const [input, setInput] = useState('');
  const [showMention, setShowMention] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [showFilePicker, setShowFilePicker] = useState(false);
  const [showUrlInput, setShowUrlInput] = useState(false);
  const [urlInputValue, setUrlInputValue] = useState('');
  const [showSearchInput, setShowSearchInput] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchResults, setSearchResults] = useState([]);

  // Gmail search state
  const [showGmailSearch, setShowGmailSearch] = useState(false);
  const [gmailQuery, setGmailQuery] = useState('');
  const [isGmailSearching, setIsGmailSearching] = useState(false);
  const [gmailError, setGmailError] = useState('');
  const [gmailResults, setGmailResults] = useState([]);
  const [gmailAttached, setGmailAttached] = useState([]); // threadIds already attached
  const [gmailTranslatedQuery, setGmailTranslatedQuery] = useState('');

  // Calendar search state
  const [showCalendarSearch, setShowCalendarSearch] = useState(false);
  const [calendarQuery, setCalendarQuery] = useState('');
  const [isCalendarSearching, setIsCalendarSearching] = useState(false);
  const [calendarError, setCalendarError] = useState('');
  const [calendarResults, setCalendarResults] = useState([]);
  const [calendarAttached, setCalendarAttached] = useState([]); // eventIds already attached
  const [calendarAskEventId, setCalendarAskEventId] = useState(null);
  const [calendarAskQuestion, setCalendarAskQuestion] = useState('');
  const [calendarAskAnswer, setCalendarAskAnswer] = useState('');
  const [isCalendarAsking, setIsCalendarAsking] = useState(false);
  const [sessions, setSessions] = useState([]);
  const [inlineImages, setInlineImages] = useState([]);

  // Title editing
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleInput, setTitleInput] = useState('');

  // Session deletion
  const [confirmDeleteSession, setConfirmDeleteSession] = useState(false);
  const [showSessionPicker, setShowSessionPicker] = useState(false);
  const [showChatSettings, setShowChatSettings] = useState(false);
  const [confirmDeleteSid, setConfirmDeleteSid] = useState(null);

  // Model + temperature
  const [chatModel, setChatModel] = useState(null);
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [temperature, setTemperature] = useState(0.7);
  const [showTempPicker, setShowTempPicker] = useState(false);
  const [showVoicePicker, setShowVoicePicker] = useState(false);

  // Files panel
  const [showFilesPanel, setShowFilesPanel] = useState(false);
  const chatInfo = useToolInfoModal('vault_chat_info_seen');
  const [guidePoint, setGuidePoint] = useState(null); // the left-hand item the Chat guide last pointed at (highlighted)
  const [sessionFiles, setSessionFiles] = useState([]); // files attached from library this session
  const [pinnedFiles, setPinnedFiles] = useState([]);   // project files pinned (always in context)
  const [showContextBar, setShowContextBar] = useState(true);

  // Chat column width: narrow (max-w-3xl) vs wide (80%)
  const [wideChat, setWideChat] = useState(() => {
    try { return localStorage.getItem('chatWide') === 'true'; } catch { return false; }
  });
  const toggleWideChat = () => setWideChat(v => {
    try { localStorage.setItem('chatWide', String(!v)); } catch { /* ignore */ }
    return !v;
  });
  const msgWidthClass = wideChat ? 'max-w-[80%] mx-auto' : 'max-w-3xl mx-auto';

  // Summarize
  const [isSummarizing, setIsSummarizing] = useState(false);
  const [showSummaryPanel, setShowSummaryPanel] = useState(false);
  const [confirmRevert, setConfirmRevert] = useState(false);
  const [summaryText, setSummaryText] = useState('');
  const [saveSummaryToNote, setSaveSummaryToNote] = useState(true);
  const [summaryNoteSaved, setSummaryNoteSaved] = useState(false);

  // Budget alert dismiss state (resets on session change)
  const [alertDismissed, setAlertDismissed] = useState(false);
  const [alertDismissedMsgCount, setAlertDismissedMsgCount] = useState(0);

  // Artifacts
  const [activeArtifacts, setActiveArtifacts] = useState(null); // { artifacts, initialIndex }

  // Follow-up suggestions
  const [suggestions, setSuggestions] = useState([]);
  const [isBranching, setIsBranching] = useState(false);
  const [branchResponseTarget, setBranchResponseTarget] = useState(null);
  const [branchResponseTitle, setBranchResponseTitle] = useState('');
  const [branchResponseProjectId, setBranchResponseProjectId] = useState('');
  const [branchResponseError, setBranchResponseError] = useState('');
  const [branchFolders, setBranchFolders] = useState([]);



  // Bookmarks — { [messageId]: true } map for current session
  const [bookmarkedMap, setBookmarkedMap] = useState({});

  // Reasoning mode
  const [reasoning, setReasoning] = useState(false);

  // Web search
  const [webSearch, setWebSearch] = useState(true);

  // Use my notes: off unless the person switches it on, and remembered for each chat on this device. A new chat has no id until its
  // first reply, so a choice made before sending is saved under the id when it arrives.
  const [useNotes, setUseNotesState] = useState(false);
  const pendingUseNotesRef = useRef(false);
  const notesKey = (id) => `vault:chat:useNotes:${id}`;
  const setUseNotes = (on) => {
    setUseNotesState(on);
    if (sessionId) { try { localStorage.setItem(notesKey(sessionId), on ? '1' : '0'); } catch { /* not remembered in a private window */ } }
  };
  useEffect(() => {
    if (!sessionId) { setUseNotesState(false); return; }
    if (pendingUseNotesRef.current) {
      pendingUseNotesRef.current = false;
      try { localStorage.setItem(notesKey(sessionId), '1'); } catch { /* ignore */ }
      return;
    }
    let stored = false;
    try { stored = localStorage.getItem(notesKey(sessionId)) === '1'; } catch { /* ignore */ }
    setUseNotesState(stored);
  }, [sessionId]);

  // Writing style: Essay (prose) or Decorative (headings, lists), remembered for each chat on this device like My notes. New chats start in Essay.
  const [replyStyle, setReplyStyleState] = useState('essay');
  const pendingStyleRef = useRef(null);
  const styleKey = (id) => `vault:chat:replyStyle:${id}`;
  const setReplyStyle = (style) => {
    setReplyStyleState(style);
    if (sessionId) { try { localStorage.setItem(styleKey(sessionId), style); } catch { /* not remembered in a private window */ } }
  };
  useEffect(() => {
    if (!sessionId) { setReplyStyleState('essay'); return; }
    if (pendingStyleRef.current) {
      try { localStorage.setItem(styleKey(sessionId), pendingStyleRef.current); } catch { /* ignore */ }
      pendingStyleRef.current = null;
      return;
    }
    let stored = null;
    try { stored = localStorage.getItem(styleKey(sessionId)); } catch { /* ignore */ }
    setReplyStyleState(stored === 'decorative' ? 'decorative' : 'essay');
  }, [sessionId]);

  // Model availability (null = unknown, true = configured, false = missing key)
  const [modelStatus, setModelStatus] = useState({ anthropic: null, gemini: null, deepseek: null, ollama: null });
  const [preflightError, setPreflightError] = useState(null);


  // Project feeling
  const [projectDominant, setProjectDominant] = useState(null);
  const [showFeelingModal, setShowFeelingModal] = useState(false);

  // Smart Model Advisor
  const [advisorOpen, setAdvisorOpen] = useState(false);
  const [advisorData, setAdvisorData] = useState(null);
  const [pendingSendPayload, setPendingSendPayload] = useState(null);
  const [advisorPendingSwitch, setAdvisorPendingSwitch] = useState(null);

  const messagesEndRef = useRef(null);
  const messageListRef = useRef(null);
  const textareaRef = useRef(null);
  const titleInputRef = useRef(null);
  const mentionTimerRef = useRef(null);
  const handleSendRef = useRef(null);

  // Hard-delete one message, or a question + its answer ('pair'). Permanent: the server removes
  // the rows, so the model also stops seeing them in later replies.
  const handleDeleteMessage = useCallback(async (index, scope) => {
    const msg = messages[index];
    if (!msg) return;
    let indices = [index];
    if (scope === 'pair') {
      if (msg.role === 'user' && messages[index + 1]?.role === 'assistant') indices = [index, index + 1];
      else if (msg.role === 'assistant' && messages[index - 1]?.role === 'user') indices = [index - 1, index];
    }
    try {
      await deleteMessages(indices);
      addToast(indices.length > 1 ? 'Question and answer deleted' : 'Message deleted');
    } catch (err) {
      addToast(err.message || 'Could not delete the message', 'error');
    }
  }, [messages, deleteMessages, addToast]);

  const startBlankChat = useCallback(() => {
    document.dispatchEvent(new CustomEvent('vault:new-chat'));
  }, []);

  const resumeLatestChat = useCallback(async () => {
    try {
      const data = await api.get('/api/chat/recent?limit=1').then((r) => r.json());
      if (Array.isArray(data) && data[0]) {
        openRecentSession(data[0], navigate, setActive);
        return;
      }
    } catch {
      // fall through to home
    }
    navigate('/');
  }, [navigate, setActive]);

  const switchChatContext = useCallback((value) => {
    startBlankChat();
    if (value === 'quick') navigate('/chat');
    else navigate(`/projects/${value}/chat`);
  }, [navigate, startBlankChat]);

  const project = projects.find((p) => p.id === projectId);

  useEffect(() => {
    api.get('/api/settings/feature-access').then(r => r.json()).then(data => {
      if (data?.flags && typeof data.flags === 'object') {
        setFeatureAccess({ ...DEFAULT_FEATURE_ACCESS, ...data.flags });
      }
    }).catch(() => {});
  }, []);

  useEffect(() => {
    api.get('/api/folders').then(r => r.json()).then(setBranchFolders).catch(() => {});
  }, []);

  const currentSession = sessions.find(s => s.sessionId === sessionId);
  const sessionTitle = currentSession?.title || '';
  const isSummarized = !!(currentSession?.isSummarized);
  const isStarred = !!(currentSession?.starred);

  const totalContentSize = messages.reduce((acc, m) => acc + (m.content?.length || 0), 0);
  const contextWarning = messages.length >= 20 && !isSummarized && totalContentSize > 12000;

  // Pre-fill input from Notes "Take to Chat"
  useEffect(() => {
    if (location.state?.draft) {
      setInput(location.state.draft);
      window.history.replaceState({}, '');
    }
  }, []);

  // Fetch pinned files for context bar
  useEffect(() => {
    if (!projectId) { setPinnedFiles([]); return; }
    api.get(`/api/files/${projectId}`)
      .then(r => r.json())
      .then(files => setPinnedFiles(files.filter(f => f.pinned)))
      .catch(() => {});
  }, [projectId]);

  // Load session files from DB when sessionId becomes known
  // Also flush any files selected before sessionId was established
  useEffect(() => {
    if (!sessionId) return;
    // Flush any in-memory selections that couldn't be saved yet (sessionId was null)
    setSessionFiles(prev => {
      prev.forEach(f => {
        api.post(`/api/session-files/${sessionId}`, { fileId: f.id }).catch(() => {});
      });
      return prev;
    });
    // Merge DB state (for page refresh / returning to session)
    api.get(`/api/session-files/${sessionId}`)
      .then(r => r.json())
      .then(files => {
        if (!Array.isArray(files) || files.length === 0) return;
        setSessionFiles(prev => {
          const existing = new Set(prev.map(f => f.id));
          const incoming = files.filter(f => !existing.has(f.id)).map(f => ({ id: f.id, name: f.name }));
          return incoming.length > 0 ? [...prev, ...incoming] : prev;
        });
      })
      .catch(() => {});
  }, [sessionId]);

  useEffect(() => {
    fetchProjects();
    if (general) { fetchSessions(); }
    else if (projectId) { setActive(projectId); fetchSessions(); }
    api.get('/api/chat/model-status').then(r => r.json()).then(setModelStatus).catch(() => {});
  }, [projectId, general]);

  // Reset alert dismiss state when switching sessions
  useEffect(() => { setAlertDismissed(false); setAlertDismissedMsgCount(0); }, [sessionId]);

  useEffect(() => { messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages]);
  useEffect(() => {
    if (transcript) {
      setInput(prev => prev.trimEnd() ? prev.trimEnd() + ' ' + transcript.trim() : transcript.trim());
      textareaRef.current?.focus();
    }
  }, [transcript]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 160) + 'px';
  }, [input]);

  useEffect(() => {
    if (sessionId) { setSummaryText(''); setShowSummaryPanel(false); setSuggestions([]); }
  }, [sessionId]);

  // Fetch follow-up suggestions after stream ends
  useEffect(() => {
    if (!isStreaming && sessionId && messages.length >= 2) {
      const recentMsgs = messages.slice(-6).map(m => ({
        role: m.role,
        content: typeof m.content === 'string' ? m.content.substring(0, 400) : '',
      }));
      api.post('/api/chat/suggestions', { sessionId, messages: recentMsgs, model: effectiveModel })
        .then(r => r.json()).then(d => setSuggestions(d.suggestions || [])).catch(() => {});
      fetchSessions();
      fetchProjects();
    } else if (isStreaming) {
      setSuggestions([]);
    }
  }, [isStreaming]);

  // Cmd+N new chat listener
  useEffect(() => {
    const handler = () => { clearMessages(); setSuggestions([]); setActiveArtifacts(null); };
    document.addEventListener('vault:new-chat', handler);
    return () => document.removeEventListener('vault:new-chat', handler);
  }, [clearMessages]);

  // Load a specific session (from sidebar or history page)
  useEffect(() => {
    const handler = (e) => {
      if (!e.detail) return;
      setShowSummaryPanel(false);
      setSummaryText('');
      setSuggestions([]);
      setActiveArtifacts(null);
      loadHistory(e.detail);
    };
    document.addEventListener('vault:load-session', handler);
    return () => document.removeEventListener('vault:load-session', handler);
  }, [loadHistory]);

  // Handle ?session= query param (e.g. from "Created from chat" links in TasksPage)
  useEffect(() => {
    const sessionParam = new URLSearchParams(location.search).get('session');
    if (sessionParam) {
      setShowSummaryPanel(false);
      setSummaryText('');
      setSuggestions([]);
      setActiveArtifacts(null);
      loadHistory(sessionParam);
    }
  }, [location.search, loadHistory]);

  const fetchSessions = useCallback(async () => {
    if (general) {
      const res = await api.get('/api/chat/sessions/general');
      setSessions(await res.json());
    } else if (projectId) {
      const res = await api.get(`/api/chat/sessions/${projectId}`);
      setSessions(await res.json());
    }
  }, [general, projectId]);

  // Load bookmark state for the active session
  useEffect(() => {
    if (!sessionId) { setBookmarkedMap({}); return; }
    api.get(`/api/bookmarks/session/${sessionId}`)
      .then(r => r.json())
      .then(ids => {
        const map = {};
        ids.forEach(id => { map[id] = true; });
        setBookmarkedMap(map);
      })
      .catch(() => {});
  }, [sessionId]);

  const handleToggleBookmark = useCallback(async (messageId) => {
    if (!sessionId || !messageId) return;
    const res = await api.post(`/api/bookmarks/${messageId}`, { sessionId });
    const data = await res.json();
    setBookmarkedMap(prev => {
      const next = { ...prev };
      if (data.bookmarked) { next[messageId] = true; } else { delete next[messageId]; }
      return next;
    });
    // Notify Layout to refresh badge
    window.dispatchEvent(new CustomEvent('vault:bookmark-changed'));
  }, [sessionId]);

  useEffect(() => {
    if (!projectId) { setProjectDominant(null); return; }
    api.get(`/api/mood/dominant/project/${projectId}`)
      .then(r => r.json())
      .then(d => setProjectDominant(d.coreEmotion ? d : null))
      .catch(() => {});
  }, [projectId]);

  const defaultProvider = providerForModel(defaultModel, MODELS);
  const projectModel = defaultProvider === 'ollama' ? null : project?.model;
  const effectiveModel = (canSelectModel ? chatModel : null) || projectModel || defaultModel || MODELS[0]?.id || '';
  const effectiveProvider = providerForModel(effectiveModel, MODELS);
  // Clear preflight error when model changes
  const prevEffectiveModelRef = useRef(effectiveModel);
  if (prevEffectiveModelRef.current !== effectiveModel) { prevEffectiveModelRef.current = effectiveModel; setPreflightError(null); }

  const handlePaste = (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imageItems = items.filter(item => item.type.startsWith('image/'));
    if (imageItems.length === 0) return;
    e.preventDefault();
    imageItems.forEach(item => {
      const file = item.getAsFile();
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        const dataUrl = ev.target.result;
        setInlineImages(prev => [...prev, {
          id: Math.random().toString(36).slice(2),
          mimeType: file.type,
          data: dataUrl.split(',')[1],
          preview: dataUrl,
        }]);
      };
      reader.readAsDataURL(file);
    });
  };

  const handleSend = async (overrideText) => {
    const text = (overrideText || input).trim();
    if (!text && inlineImages.length === 0) return;
    if (isStreaming) return;
    if (urlAttachments.some(u => u.status === 'fetching')) return;
    // Model id is optional here — server resolves via getModelsForUser (admin default for members).
    if (effectiveModel) {
      if (modelStatus[effectiveProvider] === false) {
        const label = providerLabel(effectiveProvider);
        setPreflightError({
          code: 'auth',
          message: effectiveProvider === 'ollama' ? 'Local Ollama is unavailable.' : `${label} API key is not configured.`,
          hint: providerMissingHint(effectiveProvider),
        });
        return;
      }
    }
    setPreflightError(null);
    const ids = attachments.map(a => a.id);
    const meta = attachments.map(a => ({ id: a.id, name: a.name, mimetype: a.mimetype, preview: a.preview }));
    const readyUrls = urlAttachments.filter(u => u.status === 'ready');
    const imgPayload = inlineImages.map(i => ({ mimeType: i.mimeType, data: i.data }));
    setInput('');
    setShowMention(false);
    setShowUrlInput(false);
    setUrlInputValue('');
    setShowSearchInput(false);
    setSearchQuery('');
    setSearchResults([]);
    setShowGmailSearch(false);
    setGmailQuery('');
    setGmailResults([]);
    setGmailAttached([]);
    setGmailTranslatedQuery('');
    setShowCalendarSearch(false);
    setCalendarQuery('');
    setCalendarResults([]);
    setCalendarAttached([]);
    clearAttachments();
    clearUrls();
    setInlineImages([]);
    setSuggestions([]);
    setActiveArtifacts(null);
    if (!sessionId && useNotes) pendingUseNotesRef.current = true;
    if (!sessionId) pendingStyleRef.current = replyStyle;
    await sendMessage(text, ids, meta, effectiveModel || null, readyUrls, temperature, null, reasoning, imgPayload, webSearch, useNotes, false, replyStyle);
    setTimeout(fetchSessions, 2000);
  };

  handleSendRef.current = handleSend;
  const stableSuggestionSelect = useCallback((s) => handleSendRef.current?.(s), []);

  const handleBranchFromFollowup = useCallback(async (title) => {
    if (!projectId) return;
    setIsBranching(true);
    try {
      const res = await api.post('/api/chat/sessions/branch-from-followup', {
        projectId,
        title,
        parentSessionId: sessionId,
      });
      const { sessionId: newSid } = await res.json();
      setSuggestions([]);
      setActiveArtifacts(null);
      await loadHistory(newSid);
      fetchSessions();
    } catch (err) {
      console.error('[branch-from-followup]', err);
    } finally {
      setIsBranching(false);
    }
  }, [projectId, sessionId, loadHistory, fetchSessions]);

  // After a model switch from the advisor, fire the send once the new chatModel value has committed
  useEffect(() => {
    if (advisorPendingSwitch !== null && chatModel === advisorPendingSwitch) {
      setAdvisorPendingSwitch(null);
      handleSendRef.current?.();
    }
  }, [chatModel, advisorPendingSwitch]); // eslint-disable-line react-hooks/exhaustive-deps

  const checkModelBeforeSend = async () => {
    if (!canSelectModel) {
      handleSend();
      return;
    }
    const text = input.trim();
    if (!text && inlineImages.length === 0) { handleSend(); return; }
    if (isStreaming) { handleSend(); return; }
    try {
      const res = await api.post('/api/chat/analyse-prompt', {
        prompt: text,
        currentModelId: effectiveModel,
        sessionId,
      });
      const data = await res.json();
      if (data?.mismatch) {
        setAdvisorData(data);
        setAdvisorOpen(true);
        return;
      }
    } catch { /* fall through */ }
    handleSend();
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); checkModelBeforeSend(); }
  };

  const handleInputChange = (e) => {
    const val = e.target.value;
    setInput(val);
    const cursorPos = e.target.selectionStart;
    const textBefore = val.slice(0, cursorPos);
    const atIndex = textBefore.lastIndexOf('@');
    if (atIndex !== -1 && !textBefore.slice(atIndex + 1).includes(' ')) {
      setShowMention(true);
      clearTimeout(mentionTimerRef.current);
      mentionTimerRef.current = setTimeout(() => {
        setMentionQuery(textBefore.slice(atIndex + 1));
      }, 150);
    } else {
      setShowMention(false);
      clearTimeout(mentionTimerRef.current);
    }
  };

  const handleMentionSelect = (token, extraContext = '') => {
    const cursorPos = textareaRef.current?.selectionStart || input.length;
    const atIndex = input.lastIndexOf('@', cursorPos);
    const replacement = token + extraContext;
    setInput(input.slice(0, atIndex) + replacement + input.slice(cursorPos));
    setShowMention(false);
    textareaRef.current?.focus();
  };

  const handleOpenSearch = () => {
    // Strip the @... mention text the user typed
    const cursorPos = textareaRef.current?.selectionStart || input.length;
    const atIndex = input.lastIndexOf('@', cursorPos);
    if (atIndex !== -1) setInput(input.slice(0, atIndex) + input.slice(cursorPos));
    setShowMention(false);
    setSearchQuery('');
    setSearchError('');
    setSearchResults([]);
    setShowSearchInput(true);
  };

  const handleSearch = async () => {
    if (!searchQuery.trim() || isSearching) return;
    setIsSearching(true);
    setSearchError('');
    setSearchResults([]);
    try {
      const res = await api.get(`/api/web-search?q=${encodeURIComponent(searchQuery.trim())}`);
      const data = await res.json();
      if (data.error) {
        setSearchError(data.error);
        return;
      }
      const results = data.results || [];
      if (results.length === 0) {
        setSearchError('No results found. Try a different query.');
        return;
      }
      setSearchResults(results);
      for (const result of results) {
        addUrl(result.url);
      }
    } catch (err) {
      setSearchError(err.message || 'Search failed');
    } finally {
      setIsSearching(false);
    }
  };

  const handleSearchDone = () => {
    setShowSearchInput(false);
    setSearchQuery('');
    setSearchResults([]);
    textareaRef.current?.focus();
  };

  const handleOpenGmailSearch = () => {
    const cursorPos = textareaRef.current?.selectionStart || input.length;
    const atIndex = input.lastIndexOf('@', cursorPos);
    if (atIndex !== -1) setInput(input.slice(0, atIndex) + input.slice(cursorPos));
    setShowMention(false);
    setGmailQuery('');
    setGmailError('');
    setGmailResults([]);
    setShowGmailSearch(true);
  };

  const handleGmailSearch = async () => {
    if (!gmailQuery.trim() || isGmailSearching) return;
    setIsGmailSearching(true);
    setGmailError('');
    setGmailResults([]);
    setGmailTranslatedQuery('');
    try {
      const res = await api.get(`/api/gmail/search?q=${encodeURIComponent(gmailQuery.trim())}&max=10`);
      const data = await res.json();
      if (data.error) { setGmailError(data.error); return; }
      if (data.translatedQuery && data.translatedQuery !== gmailQuery.trim()) {
        setGmailTranslatedQuery(data.translatedQuery);
      }
      const results = data.results || [];
      if (results.length === 0) { setGmailError(`No emails found${data.translatedQuery ? ` for: ${data.translatedQuery}` : ''}. Try rephrasing.`); return; }
      setGmailResults(results);
    } catch (err) {
      setGmailError(err.message || 'Gmail search failed');
    } finally {
      setIsGmailSearching(false);
    }
  };

  const handleGmailAttachThread = async (result) => {
    if (gmailAttached.includes(result.threadId)) return;
    try {
      const res = await api.get(`/api/gmail/thread/${result.threadId}`);
      const data = await res.json();
      if (data.error) { setGmailError(data.error); return; }
      const threadText = (data.messages || []).map(m =>
        `From: ${m.from}\nDate: ${m.date}\nSubject: ${m.subject}\n\n${m.body}`
      ).join('\n\n---\n\n');
      addManualAttachment({
        url: `gmail://thread/${result.threadId}`,
        title: `📧 ${result.subject}`,
        content: threadText,
      });
      setGmailAttached(prev => [...prev, result.threadId]);
    } catch (err) {
      setGmailError(err.message || 'Failed to load email thread');
    }
  };

  const handleGmailDone = () => {
    setShowGmailSearch(false);
    setGmailQuery('');
    setGmailResults([]);
    setGmailAttached([]);
    setGmailTranslatedQuery('');
    textareaRef.current?.focus();
  };

  const handleOpenCalendarSearch = () => {
    const cursorPos = textareaRef.current?.selectionStart || input.length;
    const atIndex = input.lastIndexOf('@', cursorPos);
    if (atIndex !== -1) setInput(input.slice(0, atIndex) + input.slice(cursorPos));
    setShowMention(false);
    setCalendarQuery('');
    setCalendarError('');
    setCalendarResults([]);
    setShowCalendarSearch(true);
  };

  const handleCalendarSearch = async () => {
    if (!calendarQuery.trim() || isCalendarSearching) return;
    setIsCalendarSearching(true);
    setCalendarError('');
    setCalendarResults([]);
    try {
      const res = await api.get(`/api/calendar/search?q=${encodeURIComponent(calendarQuery.trim())}&max=10`);
      const data = await res.json();
      if (data.error) { setCalendarError(data.error); return; }
      const results = data.results || [];
      if (results.length === 0) { setCalendarError('No events found. Try rephrasing.'); return; }
      setCalendarResults(results);
    } catch (err) {
      setCalendarError(err.message || 'Calendar search failed');
    } finally {
      setIsCalendarSearching(false);
    }
  };

  const handleCalendarAttachEvent = async (event) => {
    if (calendarAttached.includes(event.id)) return;
    try {
      const res = await api.get(`/api/calendar/event/${event.id}`);
      const data = await res.json();
      if (data.error) { setCalendarError(data.error); return; }
      addManualAttachment({
        url: `calendar://event/${event.id}`,
        title: `📅 ${event.title || 'Event'}`,
        content: data.text || '',
      });
      setCalendarAttached(prev => [...prev, event.id]);
    } catch (err) {
      setCalendarError(err.message || 'Failed to load event');
    }
  };

  const handleCalendarDone = () => {
    setShowCalendarSearch(false);
    setCalendarQuery('');
    setCalendarResults([]);
    setCalendarAttached([]);
    textareaRef.current?.focus();
  };

  const startEditTitle = () => {
    setTitleInput(sessionTitle);
    setEditingTitle(true);
    setTimeout(() => titleInputRef.current?.focus(), 0);
  };

  const saveTitle = async () => {
    setEditingTitle(false);
    if (!sessionId || !titleInput.trim() || titleInput.trim() === sessionTitle) return;
    await api.patch(`/api/chat/sessions/${sessionId}/title`, { title: titleInput.trim() });
    fetchSessions();
  };

  // A deleted chat is kept 30 days in the shared recycle bin, with Undo; one too big for the bin goes to Chat History -> Deleted instead.
  const deleteChat = async (sid) => {
    let data = null;
    try {
      const res = await api.delete(`/api/chat/sessions/${sid}`);
      try { data = await res.json(); } catch { /* no body */ }
      if (!res.ok) throw new Error(data?.error || 'delete failed');
    } catch (err) {
      addToast(err.message || 'The chat could not be deleted. Try again.', 'error');
      return false;
    }
    const refresh = () => { fetchSessions(); document.dispatchEvent(new CustomEvent('vault:sessions-changed')); };
    if (data?.legacy) addToast('Chat deleted. It was too big for the recycle bin, so it is under Chat History, Deleted.', 'success');
    else offerUndo({ message: 'Chat deleted. Kept 30 days in the recycle bin.', binIds: [data?.binId], restoredMessage: 'Chat restored ✓', after: refresh });
    return true;
  };

  // Save a reply, or the whole chat, as a note (filed under the chat's project when it has one) with a toast that opens it.
  const saveToNotes = async ({ title, body }) => {
    try {
      const res = await api.post('/api/notes', { title, body, project_id: projectId || null });
      const note = await res.json();
      if (!res.ok || !note?.id) throw new Error('save failed');
      addToast('Saved to Notes ✓', 'success', undefined, { label: 'Open', onClick: () => window.open(`/notes?note=${note.id}`, '_blank', 'noopener') });
    } catch {
      addToast('That could not be saved to Notes. Try again.', 'error');
    }
  };
  const handleSaveReplyToNotes = useCallback((msg) => saveToNotes(replyToNote(msg.content, sessionTitle)), [projectId, sessionTitle]); // eslint-disable-line react-hooks/exhaustive-deps
  const handleSaveChatToNotes = () => saveToNotes(chatToNote(messages, sessionTitle));

  const handleDeleteSession = async () => {
    if (!sessionId) return;
    setConfirmDeleteSession(false);
    if (!(await deleteChat(sessionId))) return;
    clearMessages();
    fetchSessions();
    document.dispatchEvent(new CustomEvent('vault:sessions-changed'));
  };

  const handleDeleteSessionById = async (sid) => {
    setConfirmDeleteSid(null);
    if (!(await deleteChat(sid))) return;
    if (sid === sessionId) clearMessages();
    fetchSessions();
    document.dispatchEvent(new CustomEvent('vault:sessions-changed'));
  };

  const handleToggleStar = async () => {
    if (!sessionId) return;
    await api.patch(`/api/chat/sessions/${sessionId}/star`);
    fetchSessions();
  };

  const handleSummarize = async () => {
    if (!sessionId || isSummarizing || messages.length < 4) return;
    setIsSummarizing(true);
    try {
      const res = await api.post(`/api/chat/sessions/${sessionId}/summarize`);
      const data = await res.json();
      if (data.summary) {
        setSummaryText(data.summary);
        await fetchSessions();
        setShowSummaryPanel(true);
        if (saveSummaryToNote && projectId) {
          try {
            const today = new Date().toISOString().slice(0, 10);
            const noteTitle = `${sessionTitle || 'Chat'} — Summary ${today}`;
            await api.post('/api/notes', { title: noteTitle, body: data.summary, project_id: projectId });
            setSummaryNoteSaved(true);
            setTimeout(() => setSummaryNoteSaved(false), 3500);
          } catch (_) {}
        }
      }
    } finally {
      setIsSummarizing(false);
    }
  };

  const handleViewSummary = async () => {
    if (summaryText) { setShowSummaryPanel(v => !v); return; }
    const res = await api.get(`/api/chat/sessions/${sessionId}/summary`);
    const data = await res.json();
    setSummaryText(data.summaryContent || '');
    setShowSummaryPanel(true);
  };

  const handleRevertSummary = async () => {
    if (!sessionId) return;
    await api.delete(`/api/chat/sessions/${sessionId}/summary`);
    setSummaryText('');
    setShowSummaryPanel(false);
    fetchSessions();
  };

  const handleOpenArtifact = useCallback((idx, blocks) => {
    setActiveArtifacts({ artifacts: blocks, initialIndex: idx });
  }, []);

  const handleBranch = useCallback(async (messageIndex) => {
    if (!sessionId) return;
    try {
      const res = await api.post(`/api/chat/sessions/${sessionId}/branch`, { messageIndex });
      const data = await res.json();
      if (data.newSessionId) {
        loadHistory(data.newSessionId);
        setSuggestions([]);
        setActiveArtifacts(null);
        setTimeout(fetchSessions, 500);
      }
    } catch (err) {
      console.error('Branch error:', err);
    }
  }, [sessionId, loadHistory, fetchSessions]);

  const openBranchResponseModal = useCallback(async (messageIndex, message) => {
    if (!sessionId || !message?.content) return;
    setBranchResponseTarget({ messageIndex, content: message.content });
    setBranchResponseTitle(sessionTitle ? `${sessionTitle} branch` : 'Branched response');
    setBranchResponseError('');

    const latestProjects = await fetchProjects().catch(() => projects);
    api.get('/api/folders').then(r => r.json()).then(setBranchFolders).catch(() => {});
    const defaultProjectId = projectId || latestProjects?.[0]?.id || projects[0]?.id || '';
    setBranchResponseProjectId(defaultProjectId ? String(defaultProjectId) : '');
  }, [fetchProjects, projectId, projects, sessionId, sessionTitle]);

  const handleBranchResponse = useCallback(async () => {
    if (!sessionId || !branchResponseTarget || !branchResponseProjectId || !branchResponseTitle.trim()) return;
    setIsBranching(true);
    setBranchResponseError('');
    try {
      const res = await api.post(`/api/chat/sessions/${sessionId}/branch-response`, {
        projectId: Number(branchResponseProjectId),
        title: branchResponseTitle.trim(),
        messageIndex: branchResponseTarget.messageIndex,
        messages: messages.map(m => ({ role: m.role, content: m.content || '' })),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to branch response');
      if (data.sessionId && data.projectId) {
        setBranchResponseTarget(null);
        setSuggestions([]);
        setActiveArtifacts(null);
        setActive(data.projectId);
        document.dispatchEvent(new CustomEvent('vault:sessions-changed'));
        navigate(`/projects/${data.projectId}/chat?session=${encodeURIComponent(data.sessionId)}`);
      }
    } catch (err) {
      setBranchResponseError(err.message || 'Failed to branch response');
    } finally {
      setIsBranching(false);
    }
  }, [branchResponseProjectId, branchResponseTarget, branchResponseTitle, messages, navigate, sessionId, setActive]);

  const lastAssistantMsg = [...messages].reverse().find((m) => m.role === 'assistant');
  const hasInput = input.trim().length > 0;

  // Token budget
  const sessionBudget = useSettingsStore(s => s.sessionBudget);
  const budgetAlertThreshold = useSettingsStore(s => s.budgetAlertThreshold ?? 80);
  const budgetCriticalThreshold = useSettingsStore(s => s.budgetCriticalThreshold ?? 100);
  const budgetReAlertFrequency = useSettingsStore(s => s.budgetReAlertFrequency ?? 'session');
  const sessionCost = sessionUsage.inputTokens > 0
    ? calcCost(sessionUsage.model || effectiveModel, sessionUsage.inputTokens, sessionUsage.outputTokens)
    : 0;
  const budgetPct = sessionBudget ? (sessionCost / sessionBudget) * 100 : 0;

  const shouldShowBudgetAlert = (() => {
    if (!alertDismissed) return true;
    if (budgetReAlertFrequency === 'session') return false;
    if (budgetReAlertFrequency === 'every10') return messages.length >= alertDismissedMsgCount + 10;
    if (budgetReAlertFrequency === 'every20') return messages.length >= alertDismissedMsgCount + 20;
    if (budgetReAlertFrequency === 'at95') return budgetPct >= 95;
    return false;
  })();

  const dismissBudgetAlert = () => { setAlertDismissed(true); setAlertDismissedMsgCount(messages.length); };

  const currentTempLabel = TEMPERATURES.find(t => t.value === temperature)?.label || 'Balanced';
  const selectedVoice = voices.find(v => v.voiceURI === selectedVoiceURI);
  const voiceLabel = selectedVoiceURI === LOCAL_CLONE_VOICE_URI
    ? LOCAL_CLONE_VOICE_LABEL
    : selectedVoice
    ? selectedVoice.name.replace(/\s*\([^)]*\)\s*/g, '').slice(0, 18)
    : 'System voice';
  const costDisplay = sessionUsage.inputTokens > 0
    ? `${formatTokens(sessionUsage.inputTokens + sessionUsage.outputTokens)} tokens · ${formatCost(calcCost(sessionUsage.model || effectiveModel, sessionUsage.inputTokens, sessionUsage.outputTokens))}`
    : null;

  const sessionListLabel = (s) => {
    const base = formatSessionLabel(s);
    return `${s.starred ? '⭐ ' : ''}${base}${s.isSummarized ? ' ✦' : ''}`;
  };

  const closeHeaderMenus = () => {
    setShowChatSettings(false);
    setShowModelPicker(false);
    setShowTempPicker(false);
    setShowVoicePicker(false);
    setShowSessionPicker(false);
  };

  // The left-hand list (the Graphics / Video Tools look). An item runs the same handler as its button in the header or composer.
  const runChatTool = (id) => {
    setGuidePoint(null);
    if (id.startsWith('session:')) {
      setShowSummaryPanel(false); setSummaryText(''); setSuggestions([]); setActiveArtifacts(null);
      loadHistory(id.slice('session:'.length));
      return;
    }
    if (CHAT_TOOLS.find((t) => t.id === id)?.needsChat && !sessionId) {
      addToast('Send a message first: this works on a chat that has started.', 'warn');
      return;
    }
    switch (id) {
      case 'new': startBlankChat(); break;
      case 'history': navigate(projectId ? `/history?projectId=${projectId}` : '/history'); break;
      case 'compose': textareaRef.current?.focus(); break;
      case 'attach': setShowUrlInput(false); setShowFilePicker(true); break;
      case 'link': setShowFilePicker(false); setShowUrlInput(true); break;
      case 'files': setShowFilesPanel((v) => !v); break;
      case 'settings': setShowChatSettings(true); break;
      case 'rename': startEditTitle(); break;
      case 'star': handleToggleStar(); break;
      case 'summarize':
        if (isSummarized) addToast('This chat is already summarized.', 'warn');
        else if (messages.length < 4) addToast('Summarize needs at least four messages.', 'warn');
        else handleSummarize();
        break;
      case 'save-notes': handleSaveChatToNotes(); break;
      case 'download': downloadChatMd(messages, sessionTitle || sessionId, project?.name); break;
      case 'delete': setConfirmDeleteSession(true); break;
      default: break;
    }
  };

  // The guide's Open buttons: open the panel that holds the control, or only highlight the item on the left. They never send,
  // summarise, save or delete (the guide's RULES promise that).
  const openFromGuide = (guideId) => {
    const tool = CHAT_GUIDE_TOOLS.find((g) => g.id === guideId)?.tool;
    if (!tool) return;
    if (tool === 'files') {
      if (projectId) setShowFilesPanel(true);
      else addToast('Workspace files are only in a project chat.', 'warn');
    } else if (['compose', 'attach', 'link', 'settings'].includes(tool)) {
      runChatTool(tool);
    }
    setGuidePoint(tool);
  };

  const chatSidebarGroups = [
    ...CHAT_GROUPS.map((label) => ({
      label,
      tip: CHAT_GROUP_TIPS[label],
      tools: CHAT_TOOLS
        // Keep and share only shows once the chat has started (a blank chat has nothing to name, save or delete).
        .filter((t) => t.group === label && (!t.projectOnly || projectId) && (!t.needsChat || sessionId))
        .map((t) => ({ ...t, tip: CHAT_TOOL_TIPS[t.id] })),
    })),
    {
      label: 'Recent chats',
      tip: project ? `The latest chats in ${project.name}. Chat History has every chat.` : 'Your latest Quick chats. Chat History has every chat.',
      tools: sessions.slice(0, 15).map((s, i) => ({
        id: `session:${s.sessionId}`,
        label: sessionListLabel(s),
        icon: 'chat',
        tip: `Open “${formatSessionLabel(s)}”.`,
        tour: i === 0 ? 'chat-recent' : undefined,
      })),
    },
  ].filter((g) => g.tools.length > 0);

  return (
    <div className="flex h-full overflow-hidden">
      <div className="hidden sm:flex flex-shrink-0">
        <VoiceInputProvider lang="en-AU">
          <ToolSidebar
            title="Chat"
            icon="chat"
            groups={chatSidebarGroups}
            current={guidePoint || (sessionId ? `session:${sessionId}` : null)}
            onSelect={runChatTool}
            onInfo={chatInfo.open}
            infoTip="How Chat works: Quick chat or a project, attaching files, settings, and keeping chats."
            onTour={startChatTour}
            tourTip="Take the Chat tour: where everything is. Nothing is sent."
          />
        </VoiceInputProvider>
      </div>

    <div className="flex flex-col flex-1 min-w-0 h-full overflow-hidden">

      {/* Header */}
      <div
        className="flex-shrink-0 px-4 h-12 flex items-center gap-2 border-b"
        style={{
          borderColor: 'var(--color-border)',
          background: MODELS.find(x => x.id === effectiveModel)?.label === 'Premium' ? '#fee2e2' : undefined,
        }}
      >
        <Tooltip text="Home: pick up any recent chat, in Quick chat or a project.">
          <button
            type="button"
            onClick={resumeLatestChat}
            className="flex-shrink-0 w-8 h-8 flex items-center justify-center rounded-lg hover:opacity-70 transition-opacity"
            style={{ color: 'var(--color-muted)' }}
          >
            {getIcon('home', { size: 16 })}
          </button>
        </Tooltip>

        {general ? (
          <span className="text-sm font-medium flex-shrink-0" style={{ color: 'var(--color-text)' }}>
            Quick chat
          </span>
        ) : project ? (
          // Opens the chat history already filtered to this project (/history?projectId=).
          <Tooltip text={`All chats in ${project.name}`}>
            <button
              type="button"
              onClick={() => navigate(`/history?projectId=${project.id}`)}
              className="text-sm font-medium flex-shrink-0 truncate max-w-[120px] hover:opacity-70 transition-opacity duration-200"
              style={{ color: 'var(--color-text)' }}
            >
              {project.name}
            </button>
          </Tooltip>
        ) : null}

        {(general ? sessionId : (project && sessionId)) && (
          <span style={{ color: 'var(--color-border)' }} className="flex-shrink-0">/</span>
        )}

        {sessionId && (
          editingTitle ? (
            <input
              ref={titleInputRef}
              value={titleInput}
              onChange={e => setTitleInput(e.target.value)}
              onBlur={saveTitle}
              onKeyDown={e => { if (e.key === 'Enter') saveTitle(); if (e.key === 'Escape') setEditingTitle(false); }}
              className="text-xs px-2 py-1 rounded-lg border outline-none flex-1 min-w-0 max-w-[200px]"
              style={{ background: 'var(--color-bg)', borderColor: 'var(--color-primary)', color: 'var(--color-text)' }}
            />
          ) : (
            <Tooltip text="Rename this chat.">
              <button
                onClick={startEditTitle}
                className="hidden sm:block text-xs truncate max-w-[180px] hover:opacity-70 transition-opacity text-left"
                style={{ color: 'var(--color-muted)' }}
              >
                {sessionTitle || formatSessionLabel(currentSession || { firstUserMsg: messages.find((m) => m.role === 'user')?.content }) || 'New chat'}
              </button>
            </Tooltip>
          )
        )}

        {sessions.length > 0 ? (
          <div className="relative flex-shrink-0">
            <button
              onClick={() => setShowSessionPicker(v => !v)}
              className="text-xs px-2 py-1 rounded-lg border outline-none flex items-center gap-1 max-w-[140px]"
              style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
            >
              <span className="truncate">
                {currentSession
                  ? sessionListLabel(currentSession)
                  : '+ New chat'}
              </span>
              {getIcon('chevron-down', { size: 10 })}
            </button>
            {showSessionPicker && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => { setShowSessionPicker(false); setConfirmDeleteSid(null); }} />
                <div
                  className="absolute left-0 top-full mt-1 z-20 rounded-xl border shadow-lg overflow-hidden"
                  style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', minWidth: '220px', maxWidth: '300px', maxHeight: '320px', overflowY: 'auto' }}
                >
                  <button
                    onClick={() => {
                      setShowSessionPicker(false);
                      startBlankChat();
                    }}
                    className="w-full text-left px-3 py-2 text-xs hover:opacity-70 border-b"
                    style={{ color: 'var(--color-primary)', borderColor: 'var(--color-border)' }}
                  >
                    + New chat
                  </button>
                  {sessions.map((s) => (
                    <div
                      key={s.sessionId}
                      className="group flex items-center gap-1 px-3 py-2 border-b last:border-b-0 hover:opacity-80"
                      style={{ background: s.sessionId === sessionId ? 'var(--color-bg)' : 'transparent', borderColor: 'var(--color-border)' }}
                    >
                      {confirmDeleteSid === s.sessionId ? (
                        <div className="flex items-center gap-2 flex-1">
                          <span className="text-xs text-red-500 flex-1">Delete this chat?</span>
                          <button onClick={() => handleDeleteSessionById(s.sessionId)} className="text-xs px-2 py-0.5 rounded bg-red-500 text-white">Yes</button>
                          <button onClick={() => setConfirmDeleteSid(null)} className="text-xs" style={{ color: 'var(--color-muted)' }}>No</button>
                        </div>
                      ) : (
                        <>
                          <button
                            onClick={() => { setShowSummaryPanel(false); setSummaryText(''); setSuggestions([]); setActiveArtifacts(null); loadHistory(s.sessionId); setShowSessionPicker(false); }}
                            className="flex-1 text-left text-xs truncate"
                            style={{ color: 'var(--color-text)' }}
                          >
                            {sessionListLabel(s)}
                          </button>
                          <Tooltip text="Delete this chat. It asks first, and the chat waits in the recycle bin for 30 days.">
                            <button
                              onClick={(e) => { e.stopPropagation(); setConfirmDeleteSid(s.sessionId); }}
                              className="opacity-0 group-hover:opacity-100 flex-shrink-0 w-5 h-5 flex items-center justify-center rounded hover:opacity-60 transition-opacity"
                              style={{ color: 'var(--color-muted)' }}
                            >
                              {getIcon('trash', { size: 12 })}
                            </button>
                          </Tooltip>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={startBlankChat}
            className="text-xs px-2 py-1 rounded-lg border transition-opacity hover:opacity-70 flex-shrink-0"
            style={{ color: 'var(--color-primary)', borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}
          >
            + New chat
          </button>
        )}

        <div className="flex-1" />

        {projectId && (
          <Tooltip text="The project's files: pin a file so every chat in this project can read it.">
            <button
              onClick={() => setShowFilesPanel(v => !v)}
              className="flex items-center gap-1.5 text-xs px-2 py-1 rounded-lg border transition-colors hover:opacity-70"
              style={{
                borderColor: showFilesPanel ? 'var(--color-primary)' : 'var(--color-border)',
                color: showFilesPanel ? 'var(--color-primary)' : 'var(--color-muted)',
                background: showFilesPanel ? 'var(--color-primary)15' : 'var(--color-surface)',
              }}
            >
              {getIcon('files', { size: 13 })}
              <span className="hidden sm:inline">Files</span>
            </button>
          </Tooltip>
        )}

        {/* Chat settings — model, temperature, etc. */}
        <div className="relative hidden sm:block">
          <Tooltip text="Model, temperature, web search, My notes, reasoning, the read-aloud voice, and Export / Share." side="bottom">
            <button
              data-tour="chat-settings"
              onClick={() => {
                setShowChatSettings(v => !v);
              }}
              className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg border transition-colors hover:opacity-70"
              style={{
                borderColor: showChatSettings ? 'var(--color-primary)' : 'var(--color-border)',
                color: showChatSettings ? 'var(--color-primary)' : 'var(--color-muted)',
                background: 'var(--color-surface)',
              }}
            >
              {getIcon('settings', { size: 13 })}
              Settings
            </button>
          </Tooltip>
          {showChatSettings && (
            <>
              <div className="fixed inset-0 z-30" onClick={closeHeaderMenus} />
              <div
                className="absolute right-0 top-full mt-1 z-40 w-80 max-h-[min(70vh,520px)] overflow-y-auto rounded-xl border shadow-lg p-3 space-y-3"
                style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
              >
                {costDisplay && (
                  <p className="text-xs px-1" style={{ color: 'var(--color-muted)' }}>{costDisplay}</p>
                )}

                {canSelectModel && (
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wide mb-1.5 px-1" style={{ color: 'var(--color-muted)' }}>Model</div>
                    <div className="space-y-1">
                      {MODELS.map(m => {
                        const unavailable = modelStatus[m.provider] === false;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => { setChatModel(m.id); }}
                            className="w-full text-left px-2 py-1.5 rounded-lg flex items-start gap-2 hover:opacity-70 transition-opacity"
                            style={{ background: effectiveModel === m.id ? 'var(--color-bg)' : 'transparent' }}
                          >
                            <span className="text-base flex-shrink-0">{m.emoji}</span>
                            <div className="flex-1 min-w-0">
                              <div className="text-xs font-medium" style={{ color: effectiveModel === m.id ? 'var(--color-primary)' : 'var(--color-text)' }}>
                                {m.label} · {m.name}{unavailable ? ' ⚠️' : ''}
                              </div>
                            </div>
                            {effectiveModel === m.id && <span className="text-xs" style={{ color: 'var(--color-primary)' }}>✓</span>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide mb-1.5 px-1" style={{ color: 'var(--color-muted)' }}>Temperature</div>
                  <div className="flex gap-1">
                    {TEMPERATURES.map(t => (
                      <button
                        key={t.value}
                        type="button"
                        onClick={() => setTemperature(t.value)}
                        className="flex-1 px-2 py-1.5 rounded-lg border text-xs transition-opacity hover:opacity-70"
                        style={{
                          borderColor: temperature === t.value ? 'var(--color-primary)' : 'var(--color-border)',
                          color: temperature === t.value ? 'var(--color-primary)' : 'var(--color-muted)',
                          background: temperature === t.value ? 'var(--color-bg)' : 'transparent',
                        }}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setWebSearch(v => !v)}
                    className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg border transition-opacity hover:opacity-70"
                    style={{
                      borderColor: webSearch ? 'var(--color-primary)' : 'var(--color-border)',
                      color: webSearch ? 'var(--color-primary)' : 'var(--color-muted)',
                    }}
                  >
                    {getIcon('globe', { size: 12 })}
                    Web search {webSearch ? 'on' : 'off'}
                  </button>
                  <Tooltip text="Let this chat read your notes that match what you write, and show which ones it used. Off unless you switch it on; remembered for this chat.">
                    <button
                      type="button"
                      onClick={() => setUseNotes(!useNotes)}
                      aria-pressed={useNotes}
                      className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg border transition-opacity hover:opacity-70"
                      style={{
                        borderColor: useNotes ? 'var(--color-primary)' : 'var(--color-border)',
                        color: useNotes ? 'var(--color-primary)' : 'var(--color-muted)',
                      }}
                    >
                      {getIcon('pen-line', { size: 12 })}
                      My notes {useNotes ? 'on' : 'off'}
                    </button>
                  </Tooltip>
                  <Tooltip text="Essay: replies written as flowing paragraphs, with few headings or bullet points. Decorative: headings, lists and bold, as before. Charts and figures appear either way. Remembered for this chat.">
                    <button
                      type="button"
                      onClick={() => setReplyStyle(replyStyle === 'essay' ? 'decorative' : 'essay')}
                      aria-label={`Writing style: ${replyStyle === 'essay' ? 'Essay' : 'Decorative'}. Switch`}
                      className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg border transition-opacity hover:opacity-70"
                      style={{ borderColor: 'var(--color-primary)', color: 'var(--color-primary)' }}
                    >
                      {getIcon('file-text', { size: 12 })}
                      {replyStyle === 'essay' ? 'Essay' : 'Decorative'}
                    </button>
                  </Tooltip>
                  {(effectiveModel.includes('sonnet') || effectiveModel.includes('opus')) && (
                    <button
                      type="button"
                      onClick={() => setReasoning(v => !v)}
                      className="flex items-center gap-1 text-xs px-2 py-1 rounded-lg border transition-opacity hover:opacity-70"
                      style={{
                        borderColor: reasoning ? 'var(--color-primary)' : 'var(--color-border)',
                        color: reasoning ? 'var(--color-primary)' : 'var(--color-muted)',
                      }}
                    >
                      {getIcon('cpu', { size: 12 })}
                      Reasoning {reasoning ? 'on' : 'off'}
                    </button>
                  )}
                </div>

                {isTTSAvailable && (
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wide mb-1.5 px-1" style={{ color: 'var(--color-muted)' }}>Read-aloud voice</div>
                    <select
                      value={selectedVoiceURI}
                      onChange={(e) => setSelectedVoiceURI(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border text-xs outline-none"
                      style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
                    >
                      <option value="">System default</option>
                      {isLocalVoiceAvailable && (
                        <option value={LOCAL_CLONE_VOICE_URI}>{LOCAL_CLONE_VOICE_LABEL}</option>
                      )}
                      {voices.map(v => (
                        <option key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang})</option>
                      ))}
                    </select>
                  </div>
                )}

                {projectId && (
                  <button
                    type="button"
                    onClick={() => { setShowFeelingModal(true); setShowChatSettings(false); }}
                    className="w-full flex items-center gap-2 text-xs px-2 py-2 rounded-lg border transition-opacity hover:opacity-70"
                    style={{ borderColor: 'var(--color-border)', color: 'var(--color-muted)' }}
                  >
                    {getIcon('smile', { size: 12 })}
                    {projectDominant ? `Feeling: ${projectDominant.coreEmotion}` : 'Log workspace feeling'}
                  </button>
                )}

                <div className="pt-1 border-t" style={{ borderColor: 'var(--color-border)' }}>
                  <ExportMenu sessionId={sessionId} projectId={projectId} />
                </div>
              </div>
            </>
          )}
        </div>

        {showFeelingModal && projectId && (
          <CheckinModal
            entityType="project"
            entityId={projectId}
            entityTitle={project?.name || 'Workspace'}
            onClose={() => setShowFeelingModal(false)}
            onSave={() => {
              setShowFeelingModal(false);
              api.get(`/api/mood/dominant/project/${projectId}`)
                .then(r => r.json())
                .then(d => setProjectDominant(d.coreEmotion ? d : null))
                .catch(() => {});
            }}
          />
        )}

        {/* Session actions — star, summarize, download, delete */}
        {sessionId && (
          <OverflowMenu
            title="Session actions"
            actions={[
              { label: isStarred ? 'Unstar' : 'Star', icon: 'star', active: isStarred, onClick: handleToggleStar },
              ...(messages.length >= 4 && !isSummarized ? [{
                label: isSummarizing ? 'Summarizing…' : 'Summarize',
                icon: 'sparkles',
                onClick: handleSummarize,
                disabled: isSummarizing,
              }] : []),
              { label: 'Download', icon: 'file-down', onClick: () => downloadChatMd(messages, sessionTitle || sessionId, project?.name) },
              ...(messages.length ? [{ label: 'Save chat to Notes', icon: 'pen-line', onClick: handleSaveChatToNotes }] : []),
              { divider: true, key: 'sep' },
              { label: 'Delete chat', icon: 'trash', danger: true, onClick: () => setConfirmDeleteSession(true) },
            ]}
          />
        )}
      </div>

      {/* Banners */}
      {confirmDeleteSession && (
        <div className="flex-shrink-0 mx-4 mt-3 px-4 py-3 rounded-xl border flex items-center gap-3" style={{ background: '#fff1f2', borderColor: '#fca5a5' }}>
          <span className="text-sm text-red-700 flex-1">Delete this chat? It stays in the recycle bin for 30 days, and you can restore it from Chat History.</span>
          <button onClick={handleDeleteSession} className="px-3 py-1.5 rounded-lg text-xs font-medium text-white bg-red-500">Delete</button>
          <button onClick={() => setConfirmDeleteSession(false)} className="text-xs" style={{ color: 'var(--color-muted)' }}>Cancel</button>
        </div>
      )}

      {isSummarized && (
        <div className="flex-shrink-0 mx-4 mt-3 px-4 py-2.5 rounded-xl border flex items-center gap-2.5 text-xs" style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}>
          <span style={{ color: 'var(--color-primary)' }}>✦</span>
          <span className="flex-1" style={{ color: 'var(--color-text)' }}>Conversation summarized — Claude is working from the summary.</span>
          <button onClick={handleViewSummary} className="font-medium hover:opacity-70" style={{ color: 'var(--color-primary)' }}>{showSummaryPanel ? 'Hide' : 'View'}</button>
          <button onClick={() => totalContentSize > 150000 ? setConfirmRevert(true) : handleRevertSummary()} className="hover:opacity-70" style={{ color: 'var(--color-muted)' }}>Revert to full thread</button>
          {confirmRevert && (
            <ConfirmModal
              title="Revert to full thread"
              message="This is a very long conversation. Reverting may approach context limits."
              confirmLabel="Continue"
              onConfirm={() => { setConfirmRevert(false); handleRevertSummary(); }}
              onCancel={() => setConfirmRevert(false)}
            />
          )}
        </div>
      )}

      {isSummarized && showSummaryPanel && summaryText && (
        <div className="flex-shrink-0 mx-4 mt-2 px-4 py-3 rounded-xl border text-xs leading-relaxed max-h-48 overflow-y-auto" style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)', color: 'var(--color-text)', whiteSpace: 'pre-wrap' }}>
          {summaryText}
        </div>
      )}

      {/* Session budget banners */}
      {sessionBudget && shouldShowBudgetAlert && budgetPct >= budgetCriticalThreshold && (
        <div className="flex-shrink-0 mx-4 mt-3 px-4 py-2.5 rounded-xl border flex items-center gap-2.5 text-xs" style={{ background: '#fff1f2', borderColor: '#fca5a5', color: '#991b1b' }}>
          <span>💸</span>
          <span className="flex-1">Session budget reached ({formatCost(sessionCost)} of {formatCost(sessionBudget)}) — consider summarising this chat.</span>
          {messages.length >= 4 && !isSummarized && (
            <label className="flex items-center gap-1.5 cursor-pointer flex-shrink-0" style={{ color: '#991b1b' }}>
              <input
                type="checkbox"
                checked={saveSummaryToNote}
                onChange={e => setSaveSummaryToNote(e.target.checked)}
                className="cursor-pointer"
              />
              Save to Notes
            </label>
          )}
          {messages.length >= 4 && !isSummarized && (
            <button
              onClick={handleSummarize}
              disabled={isSummarizing}
              className="flex-shrink-0 px-2.5 py-1 rounded-lg text-xs font-medium text-white"
              style={{ background: '#ef4444' }}
            >
              {isSummarizing ? 'Summarising…' : 'Summarise now'}
            </button>
          )}
          <button onClick={dismissBudgetAlert} className="flex-shrink-0 hover:opacity-60 transition-opacity font-bold" style={{ color: '#991b1b' }} title="Dismiss">✕</button>
        </div>
      )}

      {sessionBudget && shouldShowBudgetAlert && budgetPct >= budgetAlertThreshold && budgetPct < budgetCriticalThreshold && (
        <div className="flex-shrink-0 mx-4 mt-3 px-4 py-2.5 rounded-xl border flex items-center gap-2.5 text-xs" style={{ background: '#fffbeb', borderColor: '#fde68a', color: '#78350f' }}>
          <span>⚠️</span>
          <span className="flex-1">You've used {Math.round(budgetPct)}% of your session budget ({formatCost(sessionCost)} of {formatCost(sessionBudget)}).</span>
          <button onClick={dismissBudgetAlert} className="flex-shrink-0 hover:opacity-60 transition-opacity font-bold" style={{ color: '#78350f' }} title="Dismiss">✕</button>
        </div>
      )}

      {/* Summary saved to Notes toast */}
      {summaryNoteSaved && (
        <div className="fixed bottom-20 right-6 z-50 px-4 py-2 rounded-xl shadow-lg text-sm font-medium text-white pointer-events-none" style={{ background: 'var(--color-primary)' }}>
          Summary saved to Notes ✓
        </div>
      )}

      {/* Main content area — flex row when artifact panel open */}
      <div className="flex flex-1 overflow-hidden">

        {/* Chat column */}
        <div className="flex flex-col flex-1 min-w-0 overflow-hidden">

          {/* Context bar — shows files available to this chat */}
          {(pinnedFiles.length > 0 || sessionFiles.length > 0 || ragFallbackActive) && (
            <div
              className="flex-shrink-0 border-b px-4 py-1.5"
              style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}
            >
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={() => setShowContextBar(v => !v)}
                  className="text-xs font-medium flex items-center gap-1 hover:opacity-70 flex-shrink-0"
                  style={{ color: 'var(--color-muted)' }}
                >
                  {getIcon(showContextBar ? 'chevron-down' : 'chevron-right', { size: 11 })}
                  Files in context
                </button>
                {showContextBar && (
                  <>
                    {ragFallbackActive && (
                      <Tooltip text="Smart file search is unavailable, so the whole text of each file is sent instead. Re-upload the files to fix it.">
                        <span
                          className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border"
                          style={{ borderColor: '#f59e0b', color: '#f59e0b', background: '#f59e0b11' }}
                        >
                          ⚠ RAG unavailable — full-text fallback active
                        </span>
                      </Tooltip>
                    )}
                    {pinnedFiles.map(f => (
                      <Tooltip text="Pinned: every chat in this project can read this file.">
                        <span
                          key={`pin-${f.id}`}
                          className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border"
                          style={{ borderColor: 'var(--color-border)', color: 'var(--color-muted)' }}
                        >
                          <span aria-hidden="true">📌</span><span className="sr-only">Pinned file: </span>{f.name}
                        </span>
                      </Tooltip>
                    ))}
                    {sessionFiles.map(f => (
                      <Tooltip text="Attached to this chat only. The × removes it.">
                        <span
                          key={`sess-${f.id}`}
                          className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border"
                          style={{ borderColor: 'var(--color-primary)', color: 'var(--color-primary)' }}
                        >
                          <span aria-hidden="true">📎</span><span className="sr-only">File attached to this chat: </span>{f.name}
                          <button
                            onClick={() => {
                              if (sessionId) api.delete(`/api/session-files/${sessionId}/${f.id}`).catch(() => {});
                              setSessionFiles(prev => prev.filter(x => x.id !== f.id));
                            }}
                            className="hover:opacity-60 ml-0.5"
                            aria-label={`Remove ${f.name} from this chat`}
                          >×</button>
                        </span>
                      </Tooltip>
                    ))}
                  </>
                )}
              </div>
            </div>
          )}

          {/* Messages */}
          <SelectionToolbar projectId={projectId} sessionId={sessionId} contextRef={messageListRef} />

          {/* Width toggle — aligned to the right edge of the conversation block, desktop only */}
          <div className="hidden sm:block flex-shrink-0 px-4 pt-2 pb-0">
            <div className={`${msgWidthClass} flex justify-end`}>
              <Tooltip text={wideChat ? 'Narrow the conversation.' : 'Widen the conversation to use the whole screen.'}>
                <button
                  type="button"
                  onClick={toggleWideChat}
                  className="w-8 h-8 flex items-center justify-center rounded-lg transition-all hover:opacity-90"
                  style={{ color: '#15803d' }}
                >
                  {getIcon(wideChat ? 'collapse-horizontal' : 'expand-horizontal', { size: 18 })}
                </button>
              </Tooltip>
            </div>
          </div>

          <div ref={messageListRef} className="flex-1 overflow-y-auto">
            {messages.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full pb-16 px-6 text-center">
                <div className="w-12 h-12 rounded-2xl flex items-center justify-center mb-4" style={{ background: 'var(--color-surface)', color: 'var(--color-primary)' }}>
                  {getIcon('chat', { size: 22 })}
                </div>
                <p className="text-base font-medium mb-1" style={{ color: 'var(--color-text)' }}>
                  {project ? `Chat with ${project.name}` : 'Quick chat'}
                </p>
                <p className="text-sm max-w-xs" style={{ color: 'var(--color-muted)' }}>
                  {project ? 'Uses your workspace files and pinned URLs.' : 'Ask anything — no workspace files. Global memory still applies.'}
                </p>
                {!sessionId && (
                  <div className="mt-4 flex flex-col items-center gap-1.5">
                    <label className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--color-muted)' }}>
                      Context
                    </label>
                    <select
                      value={general ? 'quick' : String(projectId || '')}
                      onChange={(e) => switchChatContext(e.target.value)}
                      className="px-3 py-2 rounded-xl border text-xs outline-none max-w-xs"
                      style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
                    >
                      <option value="quick">Quick chat</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            ) : (
              <MemoMessageList
                messages={messages}
                isStreaming={isStreaming}
                isAiSearching={isAiSearching}
                sessionId={sessionId}
                suggestions={suggestions}
                onDelete={handleDeleteMessage}
                onBranch={handleBranch}
                onBranchResponse={openBranchResponseModal}
                onOpenArtifact={handleOpenArtifact}
                onSuggestionSelect={stableSuggestionSelect}
                onBranchFollowup={handleBranchFromFollowup}
                canBranch={!!projectId}
                isBranching={isBranching}
                messagesEndRef={messagesEndRef}
                bookmarkedMap={bookmarkedMap}
                onToggleBookmark={handleToggleBookmark}
                onSaveToNotes={handleSaveReplyToNotes}
                wideChat={wideChat}
                chatVisualCards={isAdmin || featureAccess.chatVisualCards === true}
                chatFigures={isAdmin || featureAccess.chatFigures === true}
                isTTSAvailable={isTTSAvailable}
                isSpeaking={isSpeaking}
                isGeneratingSpeech={isGeneratingSpeech}
                isPaused={isPaused}
                speakingId={speakingId}
                speak={speak}
                pauseSpeaking={pauseSpeaking}
                resumeSpeaking={resumeSpeaking}
                stopSpeaking={stopSpeaking}
              />
            )}
          </div>

          {/* Voice read-aloud status */}
          {(voiceError || speechStatus) && (
            <div className="flex-shrink-0 mx-4 mb-2 px-4 py-2.5 rounded-xl flex items-center gap-2.5 text-xs" style={{ background: voiceError ? '#fef2f2' : '#eff6ff', border: `1px solid ${voiceError ? '#fecaca' : '#bfdbfe'}`, color: voiceError ? '#991b1b' : '#1d4ed8' }}>
              {getIcon(voiceError ? 'alert-triangle' : 'loader', { size: 13, className: voiceError ? '' : 'animate-spin' })}
              <span className="flex-1">{voiceError || speechStatus}</span>
              {voiceError && (
                <button
                  type="button"
                  onClick={clearVoiceError}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium border flex-shrink-0"
                  style={{ borderColor: '#fecaca', color: '#991b1b', background: '#fff' }}
                >
                  Dismiss
                </button>
              )}
            </div>
          )}

          {/* Context warning */}
          {contextWarning && (
            <div className="flex-shrink-0 mx-4 mb-2 px-4 py-2.5 rounded-xl flex items-center gap-2.5 text-xs" style={{ background: '#fffbeb', border: '1px solid #fde68a', color: '#78350f' }}>
              {getIcon('alert-triangle', { size: 13 })}
              <span className="flex-1">This conversation is getting long ({messages.length} messages). Summarizing keeps Claude focused.</span>
              <button onClick={handleSummarize} disabled={isSummarizing} className="px-2.5 py-1 rounded-lg text-xs font-medium text-white flex-shrink-0" style={{ background: '#d97706' }}>
                {isSummarizing ? 'Summarizing…' : 'Summarize'}
              </button>
            </div>
          )}

          {/* Error banner — stream errors and pre-send preflight errors */}
          {(streamError || preflightError) && (() => {
            const err = streamError || preflightError;
            const isRed = err.code === 'auth' || err.code === 'model' || err.code === 'billing';
            const isOrange = err.code === 'billing';
            const bg = isOrange ? '#fff7ed' : isRed ? '#fff1f2' : '#fffbeb';
            const border = isOrange ? '#fed7aa' : isRed ? '#fca5a5' : '#fde68a';
            const color = isOrange ? '#9a3412' : isRed ? '#991b1b' : '#78350f';
            const icon = err.code === 'auth' ? '🔑' : err.code === 'billing' ? '💳' : err.code === 'model' ? '🤖' : err.code === 'rate_limit' ? '⏳' : '⚠️';
            return (
              <div
                className="flex-shrink-0 mx-4 mb-2 px-4 py-3 rounded-xl border flex items-start gap-3 text-xs"
                style={{ background: bg, borderColor: border, color }}
              >
                <span className="text-sm leading-none mt-0.5 flex-shrink-0">{icon}</span>
                <div className="flex-1 min-w-0">
                  <p className="font-medium">{err.message}</p>
                  {err.hint && <p className="mt-0.5 opacity-80">{err.hint}</p>}
                </div>
                <button
                  onClick={() => { clearStreamError(); setPreflightError(null); }}
                  className="flex-shrink-0 opacity-50 hover:opacity-100 transition-opacity leading-none"
                  style={{ color: 'inherit' }}
                  title="Dismiss"
                >
                  {getIcon('x', { size: 12 })}
                </button>
              </div>
            );
          })()}

          {/* Input area */}
          <div className="flex-shrink-0 px-4 pb-safe pt-1">
            <div className={msgWidthClass}>
              <div className="relative">

                {/* File picker */}
                {showFilePicker && (
                  <ChatFilePicker
                    projectId={projectId}
                    attachedIds={attachments.map(a => a.id)}
                    onUpload={(file) => { uploadAndAttach(file); setShowFilePicker(false); }}
                    onAttachExisting={(file) => { attachExisting(file); setShowFilePicker(false); }}
                    onClose={() => setShowFilePicker(false)}
                  />
                )}

                {/* URL input popover */}
                {showUrlInput && (
                  <div
                    className="absolute bottom-full mb-2 left-0 right-0 sm:right-auto z-50 flex items-center gap-2 px-3 py-2 rounded-xl border shadow-lg"
                    style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', minWidth: '320px' }}
                  >
                    {getIcon('link', { size: 14, color: 'var(--color-primary)' })}
                    <input
                      autoFocus
                      type="url"
                      value={urlInputValue}
                      onChange={e => setUrlInputValue(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') { e.preventDefault(); if (urlInputValue.trim()) { addUrl(urlInputValue.trim()); setUrlInputValue(''); setShowUrlInput(false); } }
                        if (e.key === 'Escape') { setShowUrlInput(false); setUrlInputValue(''); }
                      }}
                      placeholder="Paste a URL and press Enter…"
                      className="flex-1 bg-transparent outline-none text-sm"
                      style={{ color: 'var(--color-text)' }}
                    />
                    {urlInputValue && (
                      <button type="button" onClick={() => { addUrl(urlInputValue.trim()); setUrlInputValue(''); setShowUrlInput(false); }} className="text-xs font-medium px-2 py-1 rounded-lg" style={{ background: 'var(--color-primary)', color: '#fff' }}>Add</button>
                    )}
                  </div>
                )}

                {/* Web search input */}
                {showSearchInput && (
                  <div
                    className="absolute bottom-full mb-2 left-0 right-0 sm:right-auto z-50 rounded-xl border shadow-lg overflow-hidden"
                    style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', minWidth: '340px', maxWidth: '480px' }}
                  >
                    <div className="flex items-center gap-2 px-3 py-2.5">
                      {getIcon('search', { size: 14, color: 'var(--color-primary)' })}
                      <input
                        autoFocus
                        type="text"
                        value={searchQuery}
                        onChange={e => { setSearchQuery(e.target.value); setSearchError(''); setSearchResults([]); }}
                        onKeyDown={e => {
                          if (e.key === 'Enter') { e.preventDefault(); searchResults.length > 0 ? handleSearchDone() : handleSearch(); }
                          if (e.key === 'Escape') { setShowSearchInput(false); setSearchQuery(''); setSearchResults([]); }
                        }}
                        placeholder="What do you want to search for?"
                        className="flex-1 bg-transparent outline-none text-sm"
                        style={{ color: 'var(--color-text)' }}
                        disabled={isSearching}
                      />
                      {isSearching ? (
                        <span style={{ color: 'var(--color-primary)' }}>{getIcon('loader', { size: 14 })}</span>
                      ) : searchResults.length > 0 ? (
                        <button
                          type="button"
                          onClick={handleSearchDone}
                          className="text-xs font-medium px-2.5 py-1 rounded-lg flex-shrink-0"
                          style={{ background: 'var(--color-primary)', color: '#fff' }}
                        >
                          Done
                        </button>
                      ) : searchQuery.trim() ? (
                        <button
                          type="button"
                          onClick={handleSearch}
                          className="text-xs font-medium px-2.5 py-1 rounded-lg flex-shrink-0"
                          style={{ background: 'var(--color-primary)', color: '#fff' }}
                        >
                          Search
                        </button>
                      ) : null}
                    </div>
                    {searchError && (
                      <p className="px-3 pb-2.5 text-xs" style={{ color: '#ef4444' }}>{searchError}</p>
                    )}
                    {searchResults.length > 0 ? (
                      <div className="border-t" style={{ borderColor: 'var(--color-border)' }}>
                        {searchResults.map((r, i) => (
                          <div key={i} className="px-3 py-2 border-b last:border-b-0 text-xs" style={{ borderColor: 'var(--color-border)' }}>
                            <p className="font-medium truncate" style={{ color: 'var(--color-text)' }}>{r.title || r.url}</p>
                            {r.snippet && <p className="mt-0.5 line-clamp-2" style={{ color: 'var(--color-muted)' }}>{r.snippet}</p>}
                            <a href={r.url} target="_blank" rel="noopener noreferrer" className="mt-0.5 truncate block opacity-60 hover:opacity-100 hover:underline" style={{ color: 'var(--color-primary)' }}>{r.url}</a>
                          </div>
                        ))}
                        <p className="px-3 py-2 text-xs" style={{ color: 'var(--color-muted)' }}>
                          {searchResults.length} page{searchResults.length !== 1 ? 's' : ''} added to context · press Done or Enter
                        </p>
                      </div>
                    ) : (
                      <p className="px-3 pb-2.5 text-xs" style={{ color: 'var(--color-muted)' }}>
                        Top 3 results will be fetched and attached as context · Esc to cancel
                      </p>
                    )}
                  </div>
                )}

                {/* Gmail search */}
                {showGmailSearch && (
                  <div className="fixed inset-0 z-40" onClick={() => { setShowGmailSearch(false); setGmailQuery(''); setGmailResults([]); setGmailAttached([]); setGmailTranslatedQuery(''); }} />
                )}
                {showGmailSearch && (
                  <div
                    className="absolute bottom-full mb-2 left-0 right-0 sm:right-auto z-50 rounded-xl border shadow-lg overflow-hidden"
                    style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', minWidth: '340px', maxWidth: '520px' }}
                  >
                    <div className="flex items-center gap-2 px-3 py-2.5">
                      <span style={{ fontSize: 13, flexShrink: 0 }}>✉️</span>
                      <input
                        autoFocus
                        type="text"
                        value={gmailQuery}
                        onChange={e => { setGmailQuery(e.target.value); setGmailError(''); setGmailResults([]); }}
                        onKeyDown={e => {
                          if (e.key === 'Enter') { e.preventDefault(); gmailResults.length > 0 ? handleGmailDone() : handleGmailSearch(); }
                          if (e.key === 'Escape') { setShowGmailSearch(false); setGmailQuery(''); setGmailResults([]); setGmailAttached([]); }
                        }}
                        placeholder="Search Gmail (e.g. from:boss@company.com invoice)"
                        className="flex-1 bg-transparent outline-none text-sm"
                        style={{ color: 'var(--color-text)' }}
                        disabled={isGmailSearching}
                      />
                      {isGmailSearching ? (
                        <span style={{ color: 'var(--color-primary)' }}>{getIcon('loader', { size: 14 })}</span>
                      ) : gmailResults.length > 0 ? (
                        <button type="button" onClick={handleGmailDone}
                          className="text-xs font-medium px-2.5 py-1 rounded-lg flex-shrink-0"
                          style={{ background: 'var(--color-primary)', color: '#fff' }}>
                          Done
                        </button>
                      ) : gmailQuery.trim() ? (
                        <button type="button" onClick={handleGmailSearch}
                          className="text-xs font-medium px-2.5 py-1 rounded-lg flex-shrink-0"
                          style={{ background: 'var(--color-primary)', color: '#fff' }}>
                          Search
                        </button>
                      ) : null}
                    </div>
                    {gmailError && (
                      <p className="px-3 pb-2.5 text-xs" style={{ color: '#ef4444' }}>{gmailError}</p>
                    )}
                    {gmailTranslatedQuery && (
                      <p className="px-3 pb-1 text-xs" style={{ color: 'var(--color-muted)' }}>
                        Query: <code style={{ color: 'var(--color-primary)' }}>{gmailTranslatedQuery}</code>
                      </p>
                    )}
                    {gmailResults.length > 0 ? (
                      <div className="border-t" style={{ borderColor: 'var(--color-border)', maxHeight: '260px', overflowY: 'auto' }}>
                        {gmailResults.map((r) => {
                          const attached = gmailAttached.includes(r.threadId);
                          return (
                            <button
                              key={r.id}
                              onClick={() => handleGmailAttachThread(r)}
                              disabled={attached}
                              className="w-full text-left px-3 py-2.5 border-b last:border-b-0 transition-opacity"
                              style={{ borderColor: 'var(--color-border)', opacity: attached ? 0.5 : 1 }}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-xs font-medium truncate" style={{ color: 'var(--color-text)' }}>{r.subject}</p>
                                {attached
                                  ? <span className="text-xs flex-shrink-0" style={{ color: '#22c55e' }}>✓ Added</span>
                                  : <span className="text-xs flex-shrink-0" style={{ color: 'var(--color-primary)' }}>Attach</span>
                                }
                              </div>
                              <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--color-muted)' }}>{r.from} · {r.date ? new Date(r.date).toLocaleDateString() : ''}</p>
                              {r.snippet && <p className="text-xs mt-0.5 line-clamp-1" style={{ color: 'var(--color-muted)' }}>{r.snippet}</p>}
                            </button>
                          );
                        })}
                        {gmailAttached.length > 0 && (
                          <p className="px-3 py-2 text-xs" style={{ color: 'var(--color-muted)' }}>
                            {gmailAttached.length} thread{gmailAttached.length !== 1 ? 's' : ''} added to context · press Done or Enter
                          </p>
                        )}
                      </div>
                    ) : !gmailError && (
                      <p className="px-3 pb-2.5 text-xs" style={{ color: 'var(--color-muted)' }}>
                        Search your inbox and attach emails as context · Esc to cancel
                      </p>
                    )}
                  </div>
                )}

                {/* Calendar search */}
                {showCalendarSearch && (
                  <div className="fixed inset-0 z-40" onClick={() => { setShowCalendarSearch(false); setCalendarQuery(''); setCalendarResults([]); setCalendarAttached([]); }} />
                )}
                {showCalendarSearch && (
                  <div
                    className="absolute bottom-full mb-2 left-0 right-0 sm:right-auto z-50 rounded-xl border shadow-lg overflow-hidden"
                    style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', minWidth: '340px', maxWidth: '520px' }}
                  >
                    <div className="flex items-center gap-2 px-3 py-2.5">
                      <span style={{ fontSize: 13, flexShrink: 0 }}>📅</span>
                      <input
                        autoFocus
                        type="text"
                        value={calendarQuery}
                        onChange={e => { setCalendarQuery(e.target.value); setCalendarError(''); setCalendarResults([]); }}
                        onKeyDown={e => {
                          if (e.key === 'Enter') { e.preventDefault(); calendarResults.length > 0 ? handleCalendarDone() : handleCalendarSearch(); }
                          if (e.key === 'Escape') { setShowCalendarSearch(false); setCalendarQuery(''); setCalendarResults([]); setCalendarAttached([]); }
                        }}
                        placeholder="Search Calendar (e.g. meetings next week)"
                        className="flex-1 bg-transparent outline-none text-sm"
                        style={{ color: 'var(--color-text)' }}
                        disabled={isCalendarSearching}
                      />
                      {isCalendarSearching ? (
                        <span style={{ color: 'var(--color-primary)' }}>{getIcon('loader', { size: 14 })}</span>
                      ) : calendarResults.length > 0 ? (
                        <button type="button" onClick={handleCalendarDone}
                          className="text-xs font-medium px-2.5 py-1 rounded-lg flex-shrink-0"
                          style={{ background: 'var(--color-primary)', color: '#fff' }}>
                          Done
                        </button>
                      ) : calendarQuery.trim() ? (
                        <button type="button" onClick={handleCalendarSearch}
                          className="text-xs font-medium px-2.5 py-1 rounded-lg flex-shrink-0"
                          style={{ background: 'var(--color-primary)', color: '#fff' }}>
                          Search
                        </button>
                      ) : null}
                    </div>
                    {calendarError && (
                      <p className="px-3 pb-2.5 text-xs" style={{ color: '#ef4444' }}>{calendarError}</p>
                    )}
                    {calendarResults.length > 0 ? (
                      <div className="border-t" style={{ borderColor: 'var(--color-border)', maxHeight: '260px', overflowY: 'auto' }}>
                        {calendarResults.map((event) => {
                          const attached = calendarAttached.includes(event.id);
                          const start = event.start?.dateTime || event.start?.date || '';
                          const startLabel = start ? new Date(start).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
                          return (
                            <button
                              key={event.id}
                              onClick={() => handleCalendarAttachEvent(event)}
                              disabled={attached}
                              className="w-full text-left px-3 py-2.5 border-b last:border-b-0 transition-opacity"
                              style={{ borderColor: 'var(--color-border)', opacity: attached ? 0.5 : 1 }}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-xs font-medium truncate" style={{ color: 'var(--color-text)' }}>{event.title || '(No title)'}</p>
                                {attached
                                  ? <span className="text-xs flex-shrink-0" style={{ color: '#22c55e' }}>✓ Added</span>
                                  : <span className="text-xs flex-shrink-0" style={{ color: 'var(--color-primary)' }}>Attach</span>
                                }
                              </div>
                              {startLabel && <p className="text-xs mt-0.5" style={{ color: 'var(--color-muted)' }}>{startLabel}{event.location ? ` · ${event.location}` : ''}</p>}
                            </button>
                          );
                        })}
                        {calendarAttached.length > 0 && (
                          <p className="px-3 py-2 text-xs" style={{ color: 'var(--color-muted)' }}>
                            {calendarAttached.length} event{calendarAttached.length !== 1 ? 's' : ''} added to context · press Done or Enter
                          </p>
                        )}
                      </div>
                    ) : !calendarError && (
                      <p className="px-3 pb-2.5 text-xs" style={{ color: 'var(--color-muted)' }}>
                        Search your calendar and attach events as context · Esc to cancel
                      </p>
                    )}
                  </div>
                )}

                {/* Mention dropdown */}
                {showMention && (
                  <div className="absolute bottom-full mb-2 left-0 w-56 z-50">
                    <AtMentionDropdown query={mentionQuery} onSelect={handleMentionSelect} onSearch={handleOpenSearch} onGmailSearch={handleOpenGmailSearch} onCalendarSearch={handleOpenCalendarSearch} onClose={() => setShowMention(false)} />
                  </div>
                )}

                {/* Input box */}
                <div data-tour="chat-compose" className="rounded-2xl border shadow-sm" style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}>
                  <ChatFileBar attachments={attachments} onRemove={removeAttachment} />
                  <UrlBar urlAttachments={urlAttachments} onRemove={removeUrl} />

                  {inlineImages.length > 0 && (
                    <div className="flex flex-wrap gap-2 px-3 pt-2">
                      {inlineImages.map(img => (
                        <div key={img.id} className="relative">
                          <img
                            src={img.preview}
                            alt="pasted"
                            className="w-16 h-16 object-cover rounded-lg border"
                            style={{ borderColor: 'var(--color-border)' }}
                          />
                          <Tooltip text="Remove this picture from the message.">
                            <button
                              onClick={() => setInlineImages(prev => prev.filter(i => i.id !== img.id))}
                              className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full flex items-center justify-center text-white text-xs font-bold"
                              style={{ background: 'var(--color-muted)', lineHeight: 1 }}
                            >×</button>
                          </Tooltip>
                        </div>
                      ))}
                    </div>
                  )}

                  <textarea
                    ref={textareaRef}
                    value={input}
                    onChange={handleInputChange}
                    onKeyDown={handleKeyDown}
                    onPaste={handlePaste}
                    placeholder={
                      urlAttachments.length > 0
                        ? 'What would you like to know about this page?'
                        : attachments.length > 0
                        ? `What would you like to do with ${attachments.length === 1 ? 'this file' : 'these files'}?`
                        : project ? `Message ${project.name}…` : 'Message…'
                    }
                    rows={1}
                    className="w-full px-4 pt-3.5 pb-12 bg-transparent outline-none resize-none text-sm leading-relaxed"
                    style={{ color: 'var(--color-text)', minHeight: '56px' }}
                  />

                  <div className="flex items-center justify-between px-3 py-2.5">
                    <div className="flex items-center gap-1">
                      {/* File picker */}
                      <Tooltip text="Attach a file (PDF, Word, text, code or a picture) for this chat to read.">
                        <button
                          onClick={() => { setShowFilePicker(v => !v); setShowUrlInput(false); }}
                          className="relative w-7 h-7 flex items-center justify-center rounded-lg transition-colors"
                          style={{ color: showFilePicker || attachments.length > 0 ? 'var(--color-primary)' : 'var(--color-muted)', background: showFilePicker ? 'var(--color-bg)' : 'transparent' }}
                        >
                          {uploading ? getIcon('loader', { size: 14 }) : getIcon('upload', { size: 14 })}
                          {attachments.length > 0 && (
                            <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full text-white flex items-center justify-center font-medium" style={{ background: 'var(--color-primary)', fontSize: '9px', lineHeight: 1 }}>
                              {attachments.length}
                            </span>
                          )}
                        </button>
                      </Tooltip>

                      {/* URL attachment */}
                      <Tooltip text="Give this chat a web page address to read before it answers.">
                        <button
                          type="button"
                          onClick={() => { setShowUrlInput(v => !v); setShowFilePicker(false); }}
                          className="relative w-7 h-7 flex items-center justify-center rounded-lg transition-colors"
                          style={{ color: showUrlInput || urlAttachments.length > 0 ? 'var(--color-primary)' : 'var(--color-muted)', background: showUrlInput ? 'var(--color-bg)' : 'transparent' }}
                        >
                          {getIcon('link', { size: 14 })}
                          {urlAttachments.length > 0 && (
                            <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full text-white flex items-center justify-center font-medium" style={{ background: 'var(--color-primary)', fontSize: '9px', lineHeight: 1 }}>
                              {urlAttachments.length}
                            </span>
                          )}
                        </button>
                      </Tooltip>

                      {(isSTTAvailable || isLocalSTTAvailable) && (
                        <>
                          {/* Mic — starts recording; pulsing red dot while active */}
                          <Tooltip text="Speak your message: the words are typed into the box. Press Stop when you are done.">
                            <button
                              onClick={startListening}
                              disabled={isListening || isTranscribing}
                              className="w-7 h-7 flex items-center justify-center rounded-lg transition-all relative"
                              style={{
                                color: isListening || isTranscribing ? '#ef4444' : 'var(--color-muted)',
                                background: 'transparent',
                                opacity: isListening || isTranscribing ? 1 : undefined,
                              }}
                            >
                              {getIcon('mic', { size: 14 })}
                              {(isListening || isTranscribing) && (
                                <span
                                  className="absolute top-0.5 right-0.5 w-2 h-2 rounded-full animate-pulse"
                                  style={{ background: '#ef4444' }}
                                />
                              )}
                            </button>
                          </Tooltip>

                          {/* Live transcript preview + Stop button */}
                          {(isListening || isTranscribing) && (
                            <>
                              <span
                                className="text-xs max-w-[180px] truncate"
                                style={{ color: '#ef4444' }}
                              >
                                {interimText || (isTranscribing ? 'Transcribing locally...' : 'Listening...')}
                              </span>
                              {isListening && (
                                <Tooltip text="Stop recording">
                                  <button
                                    onClick={stopListening}
                                    className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium transition-all"
                                    style={{
                                      background: '#ef4444',
                                      color: '#fff',
                                      border: 'none',
                                      cursor: 'pointer',
                                    }}
                                  >
                                    {getIcon('square', { size: 10 })}
                                    Stop
                                  </button>
                                </Tooltip>
                              )}
                            </>
                          )}
                          {!isListening && voiceError && (
                            <span className="text-xs max-w-[240px] truncate" style={{ color: '#ef4444' }} title={voiceError}>
                              {voiceError}
                            </span>
                          )}
                        </>
                      )}


                      {attachError && <span className="text-xs ml-1" style={{ color: '#ef4444' }}>{attachError}</span>}
                    </div>

                    <Tooltip text={isStreaming ? 'Stop the answer here. What is written so far stays.' : 'Send (Enter). Shift+Enter adds a new line.'}>
                      <button
                        type="button"
                        onClick={isStreaming ? stopStreaming : () => checkModelBeforeSend()}
                        disabled={!isStreaming && !hasInput}
                        className="w-8 h-8 flex items-center justify-center rounded-xl transition-all"
                        style={{
                          background: isStreaming ? '#fee2e2' : hasInput ? 'var(--color-primary)' : 'var(--color-border)',
                          color: isStreaming ? '#ef4444' : hasInput ? '#fff' : 'var(--color-muted)',
                        }}
                      >
                        {isStreaming ? getIcon('stop-circle', { size: 16 }) : getIcon('send', { size: 15 })}
                      </button>
                    </Tooltip>
                  </div>
                </div>
              </div>

              <p className="hidden sm:block text-center text-xs mt-2" style={{ color: 'var(--color-muted)', opacity: 0.5 }}>
                Enter to send · Shift+Enter for a new line · @ adds files, emails, events or a web search
              </p>
            </div>
          </div>
        </div>

        {/* Artifact panel — fullscreen overlay on mobile, side panel on desktop */}
        {activeArtifacts && (
          <div className="fixed inset-0 z-30 sm:static sm:inset-auto sm:z-auto sm:flex sm:h-full">
            <ArtifactPanel
              artifacts={activeArtifacts.artifacts}
              initialIndex={activeArtifacts.initialIndex}
              onClose={() => setActiveArtifacts(null)}
            />
          </div>
        )}

        {/* Project files panel — fullscreen overlay on mobile, side panel on desktop */}
        {showFilesPanel && projectId && (
          <div className="fixed inset-0 z-30 sm:static sm:inset-auto sm:z-auto">
            <ProjectFilesPanel
              projectId={projectId}
              onClose={() => setShowFilesPanel(false)}
              onAttach={(file) => {
                attachExisting(file);
                const sid = sessionId;
                if (sid) api.post(`/api/session-files/${sid}`, { fileId: file.id }).catch(() => {});
                setSessionFiles(prev => prev.some(f => f.id === file.id) ? prev : [...prev, { id: file.id, name: file.name }]);
                setShowFilesPanel(false);
              }}
              onAttachUrl={(attachment) => {
                addManualAttachment(attachment);
                setShowFilesPanel(false);
              }}
              sessionFileIds={sessionFiles.map(f => f.id)}
            />
          </div>
        )}
      </div>

      {branchResponseTarget && (
        <Dialog raw
        overlayClassName="fixed inset-0 z-50 flex items-center justify-center"
        overlayStyle={{ background: 'rgba(0,0,0,0.45)' }}
        panelClassName="w-full max-w-md mx-4 rounded-2xl border shadow-xl p-6"
        panelStyle={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
      >
            <h3 className="text-base font-semibold mb-2" style={{ color: 'var(--color-text)' }}>Branch latest response</h3>
            <p className="text-xs mb-5" style={{ color: 'var(--color-muted)' }}>
              This creates a workspace chat with a collapsed summary of this thread, followed by the latest response.
            </p>
            <div className="space-y-4">
              <label className="block">
                <span className="block text-xs font-medium mb-1.5" style={{ color: 'var(--color-muted)' }}>Title</span>
                <input
                  value={branchResponseTitle}
                  onChange={e => setBranchResponseTitle(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border text-sm outline-none"
                  style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
                  autoFocus
                />
              </label>
              <label className="block">
                <span className="block text-xs font-medium mb-1.5" style={{ color: 'var(--color-muted)' }}>Workspace</span>
                <select
                  value={branchResponseProjectId}
                  onChange={e => setBranchResponseProjectId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border text-sm outline-none"
                  style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
                >
                  {branchFolders.map(folder => {
                    const folderProjects = projects.filter(p => p.folderId === folder.id);
                    if (folderProjects.length === 0) return null;
                    return (
                      <optgroup key={folder.id} label={folder.name}>
                        {folderProjects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </optgroup>
                    );
                  })}
                  <optgroup label="Unassigned">
                    {projects.filter(p => !p.folderId).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </optgroup>
                </select>
              </label>
              {branchResponseError && (
                <div className="px-3 py-2 rounded-xl border text-xs" style={{ background: '#fff1f2', borderColor: '#fca5a5', color: '#991b1b' }}>
                  {branchResponseError}
                </div>
              )}
            </div>
            <div className="flex gap-2 justify-end mt-6">
              <button
                onClick={() => setBranchResponseTarget(null)}
                className="px-4 py-2 rounded-xl text-xs border"
                style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
              >
                Cancel
              </button>
              <button
                onClick={handleBranchResponse}
                disabled={!branchResponseTitle.trim() || !branchResponseProjectId || isBranching}
                className="px-4 py-2 rounded-xl text-xs font-medium text-white hover:opacity-80 transition-opacity disabled:opacity-50"
                style={{ background: 'var(--color-primary)' }}
              >
                {isBranching ? 'Creating…' : 'Create branch'}
              </button>
            </div>
          </Dialog>
      )}

      {/* Branching loading modal */}
      {isBranching && (
        <Dialog raw
        overlayClassName="fixed inset-0 z-50 flex items-center justify-center"
        overlayStyle={{ background: 'rgba(0,0,0,0.35)' }}
        panelClassName="px-8 py-6 rounded-2xl shadow-2xl flex flex-col items-center gap-3 text-center"
        panelStyle={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', minWidth: '260px' }}
      >
            <div
              className="w-8 h-8 rounded-full border-2 border-t-transparent animate-spin"
              style={{ borderColor: 'var(--color-primary)', borderTopColor: 'transparent' }}
            />
            <p className="text-sm font-medium" style={{ color: 'var(--color-text)' }}>Creating new chat…</p>
            <p className="text-xs" style={{ color: 'var(--color-muted)' }}>
              Generating a focused opening based on your workspace context and this conversation.
            </p>
          </Dialog>
      )}

      {/* Smart Model Advisor modal */}
      <ModelAdvisorModal
        isOpen={advisorOpen}
        currentModelName={MODELS.find(m => m.id === effectiveModel)?.name || effectiveModel}
        reason={advisorData?.reason || ''}
        needsImage={advisorData?.needsImage || false}
        suggestedModels={advisorData?.suggestedModels || []}
        onSwitch={(id) => {
          if (!canSelectModel) { setAdvisorOpen(false); setPendingSendPayload(null); handleSend(); return; }
          setAdvisorOpen(false);
          setChatModel(id);
          setAdvisorPendingSwitch(id);
        }}
        onConfirm={() => { setAdvisorOpen(false); setPendingSendPayload(null); handleSend(); }}
        onDismiss={() => { setAdvisorOpen(false); setPendingSendPayload(null); }}
      />
    </div>

      {chatInfo.show && (
        <ToolInfoModal title="How Chat works" onClose={chatInfo.close}>
          {CHAT_HOW_IT_WORKS.map(([heading, text]) => (
            <div key={heading}>
              <h3 className="text-sm font-semibold mb-1" style={{ color: 'var(--color-text)' }}>{heading}</h3>
              <p className="text-sm leading-relaxed" style={{ color: 'var(--color-muted)' }}>{text}</p>
            </div>
          ))}
        </ToolInfoModal>
      )}

      <ChatTutorChat currentTool={guidePoint} onOpenTool={openFromGuide} />
    </div>
  );
}

export default ChatPage;

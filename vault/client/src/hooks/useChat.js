import { useState, useCallback, useRef } from 'react';
import api from '../utils/apiClient';
import { parseA2uiEvent, validateCard } from '../components/cards/cardCatalog.mjs';

export function useChat({ projectId, studentCards = false }) {
  const [messages, setMessages] = useState([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [sessionId, setSessionId] = useState(null);
  const [sessionUsage, setSessionUsage] = useState({ inputTokens: 0, outputTokens: 0, model: null });
  const [streamError, setStreamError] = useState(null);
  const [isSearching, setIsSearching] = useState(false);
  const [ragFallbackActive, setRagFallbackActive] = useState(false);
  const abortRef = useRef(null);
  const timeoutRef = useRef(null);

  const clearStreamError = useCallback(() => setStreamError(null), []);

  const sendMessage = useCallback(async (
    userContent,
    attachmentIds = [],
    attachmentMeta = [],
    model = null,
    urlAttachments = [],
    temperature = 0.7,
    personaId = null,
    reasoning = false,
    inlineImages = [],
    webSearch = true,
    useNotes = false,
    voiceMode = false,
    replyStyle = null, // 'essay' | 'decorative' (ChatPage's per-chat switch)
  ) => {
    setStreamError(null);
    setIsSearching(false);
    const newMessages = [...messages, { role: 'user', content: userContent, attachments: attachmentMeta, urlAttachments }];
    setMessages(newMessages);
    setIsStreaming(true);
    setMessages((prev) => [...prev, { role: 'assistant', content: '', thinking: '', receivedAt: new Date().toISOString() }]);

    const controller = new AbortController();
    abortRef.current = controller;

    // 30-second timeout — aborts if no first chunk arrives
    let gotFirstChunk = false;
    timeoutRef.current = setTimeout(() => {
      if (!gotFirstChunk) {
        controller.abort();
        setStreamError({ code: 'timeout', message: 'No response received after 30 seconds.', hint: 'The API may be unreachable. Check your API key and try again.' });
      }
    }, 30000);

    try {
      const res = await api.stream('/api/chat', {
        messages: newMessages,
        projectId: projectId || undefined,
        sessionId: sessionId || undefined,
        attachmentIds: attachmentIds.length ? attachmentIds : undefined,
        urlAttachments: urlAttachments.length ? urlAttachments : undefined,
        inlineImages: inlineImages.length ? inlineImages : undefined,
        model: model || undefined,
        temperature,
        personaId: personaId || undefined,
        reasoning: reasoning || undefined,
        webSearch: studentCards ? false : webSearch,
        ...(useNotes && !studentCards ? { useNotes: true } : {}),
        ...(voiceMode && !studentCards ? { voiceMode: true } : {}),
        ...(replyStyle && !studentCards ? { replyStyle } : {}), // Talk it through: the reply is asked for as speech
        userTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(studentCards ? { studentCards: true } : {}),
      }, controller.signal);

      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try {
          const errBody = await res.json();
          if (errBody?.error) msg = errBody.error;
        } catch { /* ignore */ }
        setStreamError({ code: res.status === 403 ? 'forbidden' : 'http', message: msg, hint: '' });
        setMessages((prev) => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last?.role === 'assistant' && !last.content) next.pop();
          if (next[next.length - 1]?.role === 'user') next.pop();
          return next;
        });
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      outer: while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split('\n');
        buffer = lines.pop();

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const data = line.slice(6).trim();
          if (data === '[DONE]') break outer;
          try {
            const parsed = JSON.parse(data);
            if (parsed.streamError) {
              setStreamError(parsed.streamError);
              // Remove the empty assistant placeholder
              setMessages((prev) => {
                const updated = [...prev];
                const last = updated[updated.length - 1];
                if (last?.role === 'assistant' && !last.content) updated.pop();
                return updated;
              });
              break outer;
            }
            if (parsed.sessionId && !sessionId) setSessionId(parsed.sessionId);
            if (parsed.a2ui) {
              const uiData = parseA2uiEvent(parsed);
              if (uiData) {
                if (!gotFirstChunk) {
                  gotFirstChunk = true;
                  clearTimeout(timeoutRef.current);
                }
                setMessages((prev) => {
                  const updated = [...prev];
                  const last = updated[updated.length - 1];
                  if (last?.role === 'assistant') updated[updated.length - 1] = { ...last, uiData };
                  return updated;
                });
              }
            }
            if (parsed.usage) {
              setSessionUsage(u => ({
                inputTokens: u.inputTokens + (parsed.usage.inputTokens || 0),
                outputTokens: u.outputTokens + (parsed.usage.outputTokens || 0),
                model: parsed.usage.model || u.model,
              }));
              if (parsed.usage.ragFallbackActive) setRagFallbackActive(true);
              // "Use my notes": which notes this reply was given, shown under it
              if (Array.isArray(parsed.usage.notesUsed)) {
                const notesUsed = parsed.usage.notesUsed;
                setMessages((prev) => {
                  const updated = [...prev];
                  const last = updated[updated.length - 1];
                  if (last?.role === 'assistant') updated[updated.length - 1] = { ...last, notesUsed };
                  return updated;
                });
              }
            }
            if (parsed.searching) {
              if (!gotFirstChunk) {
                gotFirstChunk = true;
                clearTimeout(timeoutRef.current);
              }
              setIsSearching(true);
            }
            if (parsed.delta) {
              setIsSearching(false);
              if (!gotFirstChunk) {
                gotFirstChunk = true;
                clearTimeout(timeoutRef.current);
              }
              setMessages((prev) => {
                const updated = [...prev];
                const last = updated[updated.length - 1];
                if (last?.role === 'assistant') {
                  updated[updated.length - 1] = { ...last, content: last.content + parsed.delta };
                }
                return updated;
              });
            }
            if (parsed.thinkingDelta) {
              if (!gotFirstChunk) {
                gotFirstChunk = true;
                clearTimeout(timeoutRef.current);
              }
              setMessages((prev) => {
                const updated = [...prev];
                const last = updated[updated.length - 1];
                if (last?.role === 'assistant') {
                  updated[updated.length - 1] = { ...last, thinking: (last.thinking || '') + parsed.thinkingDelta };
                }
                return updated;
              });
            }
          } catch (e) {
            // ignore JSON parse errors
          }
        }
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('Chat error:', err);
        setStreamError({ code: 'unknown', message: 'Connection error.', hint: err.message });
      }
      // Remove the empty assistant placeholder on any error/abort
      setMessages((prev) => {
        const updated = [...prev];
        const last = updated[updated.length - 1];
        if (last?.role === 'assistant' && !last.content) updated.pop();
        return updated;
      });
    } finally {
      clearTimeout(timeoutRef.current);
      setIsStreaming(false);
      setIsSearching(false);
      abortRef.current = null;
    }
  }, [messages, projectId, sessionId, studentCards]);

  const stopStreaming = useCallback(() => abortRef.current?.abort(), []);

  const loadHistory = useCallback(async (sid) => {
    const res = await api.get(`/api/chat/history/${sid}`);
    const history = await res.json();
    if (!res.ok) {
      setMessages([]);
      setSessionId(null);
      setStreamError({ code: res.status === 410 ? 'deleted' : 'history', message: history?.error || 'Could not open chat history.', hint: '' });
      return;
    }
    if (!Array.isArray(history)) {
      setMessages([]);
      setSessionId(null);
      setStreamError({ code: 'history', message: 'Chat history response was invalid.', hint: '' });
      return;
    }
    setStreamError(null);
    setMessages(history.map((m) => {
      const uiCheck = validateCard(m.uiData);
      return {
        role: m.role,
        content: m.content,
        id: m.id,
        receivedAt: m.createdAt,
        ...(uiCheck.ok ? { uiData: uiCheck.value } : {}),
      };
    }));
    setSessionId(sid);
  }, []);

  const clearMessages = useCallback(() => {
    setMessages([]);
    setSessionId(null);
  }, []);

  const deleteMessagePair = useCallback(async (startIndex) => {
    if (!sessionId) return;
    await api.delete('/api/chat/messages/pair', { sessionId, startIndex });
    setMessages(prev => {
      const updated = [...prev];
      updated.splice(startIndex, 2);
      return updated;
    });
  }, [sessionId]);

  // Hard-delete messages by position. The server deletes by id, and messages streamed in THIS
  // session don't carry an id yet, so any missing ids are looked up from the saved history first
  // (only trusted when the saved chat lines up with what's on screen). Throws on failure so the
  // caller can show it; the on-screen list only changes after the server confirms.
  const deleteMessages = useCallback(async (indices) => {
    if (!sessionId) throw new Error('This chat has not been saved yet');
    const targets = [...new Set(indices)].filter((i) => Number.isInteger(i) && i >= 0 && i < messages.length);
    if (!targets.length) return;
    let ids = targets.map((i) => messages[i]?.id);
    if (ids.some((id) => !id)) {
      const hres = await api.get(`/api/chat/history/${sessionId}`);
      const hist = await hres.json().catch(() => null);
      if (!hres.ok || !Array.isArray(hist)) throw new Error('Could not look that message up — reload the chat and try again');
      const aligned = hist.length === messages.length;
      ids = targets.map((i) => {
        const m = messages[i];
        if (m.id) return m.id;
        const h = hist[i];
        return h && h.role === m.role && (aligned || h.content === m.content) ? h.id : null;
      });
      if (ids.some((id) => !id)) throw new Error('Could not match that message to the saved chat — reload the chat and try again');
    }
    const res = await api.delete('/api/chat/messages', { ids });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'Delete failed');
    const gone = new Set(targets);
    setMessages((prev) => prev.filter((_, i) => !gone.has(i)));
  }, [sessionId, messages]);

  // Regenerate: remove last assistant (and possibly user) pair, re-send last user message
  const regenerate = useCallback(async (lastUserText, attachmentIds, attachmentMeta, model, urlAttachments, temperature, personaId, reasoning, webSearch = true, useNotes = false) => {
    if (isStreaming) return;
    // Remove last 2 messages (user + assistant)
    let lastUserContent = lastUserText;
    let removedCount = 0;
    setMessages(prev => {
      const updated = [...prev];
      // Find last user message
      const lastAssistantIdx = updated.length - 1;
      const lastUserIdx = updated.length - 2;
      if (updated[lastAssistantIdx]?.role === 'assistant' && updated[lastUserIdx]?.role === 'user') {
        if (!lastUserContent) lastUserContent = updated[lastUserIdx].content;
        updated.splice(lastUserIdx, 2);
        removedCount = 2;
      }
      return updated;
    });
    // Delete from DB
    if (sessionId) {
      const msgs = await api.get(`/api/chat/history/${sessionId}`).then(r => r.json());
      if (msgs.length >= 2) {
        await api.delete('/api/chat/messages/pair', { sessionId, startIndex: msgs.length - 2 });
      }
    }
    // Re-send
    if (lastUserContent) {
      await sendMessage(lastUserContent, attachmentIds || [], attachmentMeta || [], model, urlAttachments || [], temperature || 0.7, personaId, reasoning, [], studentCards ? false : webSearch, useNotes);
    }
  }, [isStreaming, sessionId, sendMessage, studentCards]);

  return { messages, isStreaming, isSearching, sessionId, sessionUsage, sendMessage, stopStreaming, loadHistory, clearMessages, deleteMessagePair, deleteMessages, regenerate, streamError, clearStreamError, ragFallbackActive };
}

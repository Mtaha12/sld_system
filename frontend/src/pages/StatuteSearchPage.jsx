import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Eye, BookOpen, AlertCircle, RotateCcw, X, Search as SearchIcon, FileText, Paperclip, History, Trash2, Clock } from 'lucide-react';
import { statuteService } from '../features/statutes/services/statuteService';
import { settingService } from '../services/settingService';
import SearchableLawSelect from '../features/statutes/components/SearchableLawSelect';
import Modal from '../components/ui/Modal';
import Pagination from '../components/ui/Pagination';
import { formatWordDocumentDisplay } from '../utils/wordFormatter';
import { compareSections } from '../utils/sectionComparator';
import { sortLawsWithPriority } from '../utils/priorityOrdering';
import { downloadOrViewAttachment, getAttachmentDisplayName, getAttachmentUrl as resolveBackendAttachmentUrl } from '../utils/attachmentDownloader';

/* ── Shared form field styles ────────────────────────────────────────── */
const inp =
  'w-full bg-white dark:bg-[#1a2234] text-gray-800 dark:text-gray-100 placeholder-gray-400 text-sm px-3.5 py-2 rounded-lg ' +
  'border border-slate-200/90 dark:border-slate-700 outline-none focus:ring-2 focus:ring-[#3d4a7a]/50 h-[38px] shadow-2xs transition-all';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const HISTORY_KEY = 'sld_statute_search_history_v1';

/* ── Yellow Word Highlighting Component ─────────────────────────────────── */
const Highlight = React.memo(({ text, terms = [] }) => {
  if (!text) return null;
  const str = String(text);

  const tokens = useMemo(() => {
    const set = new Set();
    (Array.isArray(terms) ? terms : [terms]).forEach(t => {
      if (!t) return;
      const clean = String(t).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (clean.length >= 2) {
        set.add(clean);
        clean.split(/\s+/).forEach(word => {
          if (word.length >= 2) set.add(word);
        });
      }
    });
    return Array.from(set);
  }, [terms]);

  if (tokens.length === 0) return <span>{str}</span>;

  try {
    const regex = new RegExp(`(${tokens.join('|')})`, 'gi');
    const parts = str.split(regex);
    const lowerTokenSet = new Set(tokens.map(t => t.toLowerCase()));

    return (
      <span>
        {parts.map((part, i) => {
          if (!part) return null;
          const isMatch = lowerTokenSet.has(part.toLowerCase());
          return isMatch ? (
            <mark key={i} className="bg-yellow-300 text-slate-950 font-bold px-0.5 rounded shadow-2xs">
              {part}
            </mark>
          ) : (
            <span key={i}>{part}</span>
          );
        })}
      </span>
    );
  } catch (e) {
    return <span>{str}</span>;
  }
});

const StatuteSearchPage = () => {
  // Search Form State
  const [selectLaw, setSelectLaw]   = useState('');
  const [section, setSection]       = useState('');
  const [text, setText]             = useState('');
  const [text2, setText2]           = useState('');

  // Alphabetical Filter State
  const [activeLetter, setActiveLetter] = useState(null);

  // Results State
  const [statuteResults, setStatuteResults] = useState(null);
  const [loading, setLoading]               = useState(false);
  const [error, setError]                   = useState(null);
  const [viewStatute, setViewStatute]       = useState(null);
  const [currentPage, setCurrentPage]       = useState(1);
  const [itemsPerPage, setItemsPerPage]     = useState(100);
  const resultsRef                          = useRef(null);

  // Automatically scroll to extracted results list upon search completion or pagination
  useEffect(() => {
    if (statuteResults !== null && resultsRef.current) {
      const timer = setTimeout(() => {
        resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [statuteResults, currentPage]);

  // Search History from localStorage
  const [history, setHistory] = useState(() => {
    try {
      const saved = localStorage.getItem(HISTORY_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [urlSearchParams] = useSearchParams();

  // Laws Options State
  const [lawOptions, setLawOptions] = useState([]);

  // Auto-search if URL parameters are passed (e.g. from featured cards)
  useEffect(() => {
    const lawQ = urlSearchParams.get('law') || urlSearchParams.get('query');
    const secQ = urlSearchParams.get('section');
    const txtQ = urlSearchParams.get('text');
    if (lawQ || secQ || txtQ) {
      if (lawQ) setSelectLaw(lawQ);
      if (secQ) setSection(secQ);
      if (txtQ) setText(txtQ);

      setLoading(true);
      setError(null);
      statuteService.getStatutes({
        limit: 1000,
        ...(lawQ ? { law: lawQ } : {}),
        ...(secQ ? { section: secQ } : {}),
        ...(txtQ ? { text: txtQ } : {})
      }).then(res => {
        setStatuteResults(Array.isArray(res) ? res : []);
      }).catch(err => {
        setError(err?.response?.data?.message || 'Search execution encountered an error.');
      }).finally(() => {
        setLoading(false);
      });
    }
  }, [urlSearchParams]);

  // Fetch Laws that exist in Manage Law/Statute settings + statutes database
  useEffect(() => {
    let isMounted = true;
    Promise.allSettled([
      settingService.getLaws({ limit: 10000 }),
      statuteService.getDistinctLaws()
    ]).then(([settingsRes, distinctRes]) => {
      if (!isMounted) return;
      const seen = new Set();
      const list = [];
      const normalizeLawKey = (s) => String(s || '').toLowerCase().replace(/\s*,\s*/g, ',').replace(/\s+/g, ' ').trim();

      // 1. Laws from Manage Law / Statute (settingService)
      if (settingsRes.status === 'fulfilled') {
        const lawsArr = Array.isArray(settingsRes.value?.data)
          ? settingsRes.value.data
          : Array.isArray(settingsRes.value)
          ? settingsRes.value
          : [];
        for (const item of lawsArr) {
          const name = String(item.name || item.law || '').trim();
          const key = normalizeLawKey(name);
          if (name && key && !seen.has(key)) {
            seen.add(key);
            list.push({ value: name, label: name });
          }
        }
      }

      // 2. Distinct laws from Statutes collection
      if (distinctRes.status === 'fulfilled' && Array.isArray(distinctRes.value)) {
        for (const raw of distinctRes.value) {
          const name = String(raw || '').trim();
          const key = normalizeLawKey(name);
          if (name && key && !seen.has(key)) {
            seen.add(key);
            list.push({ value: name, label: name });
          }
        }
      }

      setLawOptions(sortLawsWithPriority(list, o => o.label));
    }).catch(err => {
      console.warn('Could not load laws for StatuteSearchPage:', err);
    });

    return () => { isMounted = false; };
  }, []);

  // Filtered laws by selected alphabetical letter
  const lawsForActiveLetter = useMemo(() => {
    if (!activeLetter) return [];
    return lawOptions.filter(l => (l.label || l.value).trim().toUpperCase().startsWith(activeLetter));
  }, [activeLetter, lawOptions]);

  // Save query to localStorage search history
  const saveToHistory = useCallback((params, count) => {
    const parts = [];
    if (params.law) parts.push(params.law);
    if (params.section) parts.push(`Sec ${params.section}`);
    if (params.text) parts.push(`"${params.text}"`);
    if (params.text2) parts.push(`"${params.text2}"`);

    const title = parts.join(' • ') || 'General Statute Search';
    const entry = {
      id: Date.now(),
      title,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      date: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
      count,
      filters: { ...params }
    };

    setHistory(prev => {
      const filtered = prev.filter(p => p.title !== title);
      const updated = [entry, ...filtered].slice(0, 15);
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(updated));
      } catch {}
      return updated;
    });
  }, []);

  const handleClearHistory = () => {
    setHistory([]);
    try {
      localStorage.removeItem(HISTORY_KEY);
    } catch {}
  };

  const handleSelectHistory = (entry) => {
    if (!entry?.filters) return;
    const f = entry.filters;
    setSelectLaw(f.law || '');
    setSection(f.section || '');
    setText(f.text || '');
    setText2(f.text2 || '');
    handleSearch({
      law: f.law || '',
      section: f.section || '',
      text: f.text || '',
      text2: f.text2 || ''
    });
  };

  // Handle Search Submission
  const handleSearch = async (overrideParams = null) => {
    setError(null);

    const activeLaw   = overrideParams ? (overrideParams.law || '') : selectLaw;
    const activeSec   = overrideParams ? (overrideParams.section || '') : section;
    const activeText  = overrideParams ? (overrideParams.text || '') : text;
    const activeText2 = overrideParams ? (overrideParams.text2 || '') : text2;

    const hasAny = Boolean(activeLaw.trim() || activeSec.trim() || activeText.trim() || activeText2.trim());
    if (!hasAny) {
      setError('Please select a Law or enter a Section / Text keyword to search.');
      return;
    }

    setLoading(true);
    setStatuteResults(null);
    setCurrentPage(1);

    try {
      const searchParams = { limit: 1000 };
      if (activeLaw.trim())   searchParams.law     = activeLaw.trim();
      if (activeSec.trim())   searchParams.section = activeSec.trim();
      if (activeText.trim())  searchParams.text    = activeText.trim();
      if (activeText2.trim()) searchParams.text2   = activeText2.trim();

      const statutes = await statuteService.getStatutes(searchParams);
      const list = Array.isArray(statutes) ? statutes : [];

      setStatuteResults(list);
      saveToHistory({
        law: activeLaw.trim(),
        section: activeSec.trim(),
        text: activeText.trim(),
        text2: activeText2.trim()
      }, list.length);
    } catch (err) {
      setError(err?.response?.data?.message || 'Search execution encountered an error. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  // Reset form
  const handleReset = () => {
    setSelectLaw('');
    setSection('');
    setText('');
    setText2('');
    setActiveLetter(null);
    setStatuteResults(null);
    setCurrentPage(1);
    setError(null);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      handleSearch();
    }
  };

  const handleLetterClick = (letter) => {
    if (activeLetter === letter) {
      setActiveLetter(null);
    } else {
      setActiveLetter(letter);
    }
  };

  const getAttachmentUrl = (f) => {
    if (!f) return null;
    if (typeof f === 'string') return resolveBackendAttachmentUrl(f);
    if (f.url) return resolveBackendAttachmentUrl(f.url);
    if (f.path) return resolveBackendAttachmentUrl(f.path);
    if (f.name) return resolveBackendAttachmentUrl(f.name);
    return null;
  };

  const findRowAttachment = (block, statute) => {
    if (Array.isArray(block?.attachments) && block.attachments.length > 0) {
      return block.attachments[0];
    }
    if (block?.attachment) return block.attachment;
    if (Array.isArray(statute?.attachments) && statute.attachments.length > 0) {
      return statute.attachments[0];
    }
    if (statute?.attachment) return statute.attachment;
    if (statute?.attachmentName) return statute.attachmentName;
    return null;
  };

  const formatDisplayDate = (dVal) => {
    if (!dVal) return '—';
    const d = new Date(dVal);
    if (isNaN(d.getTime())) {
      return String(dVal);
    }
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  };

  /**
   * Block-based flattened rows:
   * If a statute has 4 blocks, it is expanded into 4 entries.
   * Sorted with the latest date on top, then all others descending according to date.
   */
  const flattenedRows = useMemo(() => {
    if (!Array.isArray(statuteResults)) return [];
    const rows = [];

    const parseDateVal = (dStr) => {
      if (!dStr) return 0;
      const t = new Date(dStr).getTime();
      return isNaN(t) ? 0 : t;
    };

    const t1 = text.trim().toLowerCase();
    const t2 = text2.trim().toLowerCase();
    const hasTextFilter = Boolean(t1 || t2);

    statuteResults.forEach((s, sIdx) => {
      const rawBlocks = Array.isArray(s.blocks) && s.blocks.length > 0
        ? s.blocks
        : [{
            _id: s._id || s.id,
            sectionHeading: s.sectionHeading || s.heading || '',
            fromDate: s.dated || s.fromDate || '',
            toDate: s.toDate || '',
            detail: s.detail || '',
            attachments: s.attachments || []
          }];

      rawBlocks.forEach((b, bIdx) => {
        // When text query is active, only include blocks that match the search term(s)
        if (hasTextFilter) {
          const blkContent = `${b.sectionHeading || ''} ${b.detail || ''}`.toLowerCase();
          if (t1 && !blkContent.includes(t1)) return;
          if (t2 && !blkContent.includes(t2)) return;
        }

        const att = findRowAttachment(b, s);
        const blockDate = b.fromDate || s.dated || s.fromDate || '';
        const sortTime = parseDateVal(blockDate);

        rows.push({
          rowKey: `${s.id || s._id || sIdx}-block-${b._id || bIdx}-${sortTime}`,
          statute: s,
          block: b,
          blockId: b._id || b.id || '',
          blockIndex: bIdx,
          totalBlocks: rawBlocks.length,
          srNumber: s.srNumber || s.id || (sIdx + 1),
          statuteId: s.statuteId || s.statute_id || s.srNumber || '',
          law: s.law || '—',
          chapter: s.chapter || '—',
          section: s.section || '—',
          sectionHeading: b.sectionHeading || s.heading || s.sectionHeading || '—',
          detail: b.detail || '',
          fromDate: blockDate,
          toDate: b.toDate || '',
          sortTime,
          attachment: att
        });
      });
    });

    // Sort: Section-wise ascending (smart numeric & schedule ordinals), then latest date descending
    const sorted = rows.sort((a, b) => {
      const secDiff = compareSections(a.section, b.section);
      if (secDiff !== 0) return secDiff;
      return b.sortTime - a.sortTime;
    });

    // If a client searches only law (e.g. Sales Tax Act, 1990) with no section,
    // show list of law from only the latest dated block, hiding older duplicate amendment blocks.
    // When user explicitly searches Law + Section, show all historical blocks for that section.
    const isSectionSearched = Boolean(section && String(section).trim());
    if (!isSectionSearched) {
      const seenSections = new Set();
      const latestOnlyRows = [];
      for (const r of sorted) {
        const secNorm = String(r.section || '').trim().toLowerCase();
        const lawNorm = String(r.law || '').trim().toLowerCase();
        const key = `${lawNorm}:::${secNorm}`;
        if (!seenSections.has(key)) {
          seenSections.add(key);
          latestOnlyRows.push(r);
        }
      }
      return latestOnlyRows;
    }

    return sorted;
  }, [statuteResults, text, text2, section]);

  const totalBlockRows = flattenedRows.length;
  const totalPages = Math.max(1, Math.ceil(totalBlockRows / itemsPerPage));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * itemsPerPage;
  const paginatedRows = useMemo(
    () => flattenedRows.slice(startIndex, startIndex + itemsPerPage),
    [flattenedRows, startIndex, itemsPerPage]
  );

  const hasTextSearch = Boolean(text.trim() || text2.trim());

  const handleRowViewAction = (row) => {
    const statuteId = row.statute?._id || row.statute?.mongoId || row.statute?.id || row.statute?.statuteId || row.statute?.srNumber || row.srNumber || row.statuteId;
    const blockId = row.block?._id || row.block?.id || row.blockId || '';
    const blockIndex = row.blockIndex !== undefined && row.blockIndex !== null ? row.blockIndex : '';
    const url = `/statutes/view/${encodeURIComponent(statuteId)}?blockId=${encodeURIComponent(blockId)}&blockIndex=${encodeURIComponent(blockIndex)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="w-full max-w-7xl mx-auto px-2 sm:px-4 py-3 animate-fade-in" onKeyDown={handleKeyDown}>
      {/* ── Page Title ───────────────────────────────────────────────────── */}
      <h1 className="text-2xl font-bold text-gray-800 dark:text-gray-100 mb-3 tracking-tight">
        Statute Search
      </h1>

      {/* ── Main Two-Column Layout: Search Form on Left + Search History on Right ── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 mb-5 items-start">
        
        {/* Left Column (9 cols): Search Form ── */}
        <div className="lg:col-span-9 rounded-xl overflow-hidden shadow-sm border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
          
          {/* Top Bar */}
          <div className="bg-white dark:bg-gray-800 px-6 py-3 flex items-center justify-between border-b border-gray-200 dark:border-gray-700">
            <span className="text-sm font-semibold text-gray-800 dark:text-gray-200">
              Law + Section Search
            </span>
            <button
              onClick={() => handleSearch()}
              disabled={loading}
              className="px-5 py-1.5 bg-[#3d4a7a] hover:bg-[#2e3a6a] text-white text-sm font-semibold rounded transition-colors disabled:opacity-60 cursor-pointer shadow-sm"
            >
              {loading ? 'Searching…' : 'Search'}
            </button>
          </div>

          {/* Light Cyan/Sky Blue Search Panel */}
          <div className="bg-[#a8cfe0] dark:bg-[#2b4c63] px-6 sm:px-8 py-6 transition-colors">
            
            {error && (
              <div className="mb-4 px-4 py-2.5 bg-red-50 border border-red-200 text-red-700 text-xs rounded-md flex items-center gap-2 animate-fade-in">
                <AlertCircle className="w-4 h-4 shrink-0 text-red-500" />
                <span>{error}</span>
              </div>
            )}

            {/* Row 1: Select Law (wide) · Enter Section (text input typed by user) */}
            <div className="flex flex-col sm:flex-row gap-4 mb-4 items-center">
              <div className="w-full sm:w-[70%]">
                <SearchableLawSelect
                  value={selectLaw}
                  onChange={(val) => {
                    const clean = typeof val === 'string' ? val : (val?.target?.value ?? '');
                    setSelectLaw(clean);
                  }}
                  options={lawOptions}
                  placeholder="Select or enter Law/Statute..."
                />
              </div>
              <div className="w-full sm:flex-1">
                <input
                  type="text"
                  className={inp}
                  placeholder="Enter Section (e.g. 2, 23, 23C)..."
                  value={section}
                  onChange={(e) => setSection(e.target.value)}
                />
              </div>
            </div>

            {/* Row 2: Enter Text · Enter Text 2 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-5">
              <input
                className={inp}
                placeholder="Enter Text (e.g. sales tax, exemption)..."
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <input
                className={inp}
                placeholder="Enter Text 2 (optional)..."
                value={text2}
                onChange={(e) => setText2(e.target.value)}
              />
            </div>

            {/* Centered Search Button + Reset Button */}
            <div className="flex items-center justify-center gap-3">
              <button
                onClick={handleReset}
                className="px-5 py-1.5 border border-white/70 text-gray-800 dark:text-white text-sm font-medium rounded hover:bg-white/20 transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Reset
              </button>
              <button
                onClick={() => handleSearch()}
                disabled={loading}
                className="px-10 py-2 bg-[#3d4a7a] hover:bg-[#2e3a6a] text-white text-sm font-semibold rounded transition-colors disabled:opacity-60 min-w-[120px] shadow-sm cursor-pointer"
              >
                {loading ? (
                  <span className="flex items-center justify-center gap-2">
                    <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                    </svg>
                    Searching…
                  </span>
                ) : 'Search'}
              </button>
            </div>

            {/* Alphabetical Order Section */}
            <div className="mt-7 pt-4 border-t border-white/30 text-center">
              <h3 className="text-lg font-bold text-gray-800 dark:text-gray-100 mb-2">
                Alphabetical Order
              </h3>

              <div className="flex flex-wrap items-center justify-center gap-1 text-sm font-bold text-gray-800 dark:text-gray-200 select-none">
                {ALPHABET.map((letter, idx) => (
                  <React.Fragment key={letter}>
                    <button
                      type="button"
                      onClick={() => handleLetterClick(letter)}
                      className={`px-1.5 py-0.5 rounded transition-all cursor-pointer ${
                        activeLetter === letter
                          ? 'bg-[#3d4a7a] text-white scale-110 shadow-sm'
                          : 'hover:text-[#3d4a7a] hover:bg-white/40'
                      }`}
                      title={`Browse laws starting with ${letter}`}
                    >
                      {letter}
                    </button>
                    {idx < ALPHABET.length - 1 && (
                      <span className="text-gray-600 dark:text-gray-400 font-normal">|</span>
                    )}
                  </React.Fragment>
                ))}
              </div>

              {/* Alphabetical Laws Drawer */}
              {activeLetter && (
                <div className="mt-3 p-3 bg-white/95 dark:bg-gray-800/95 rounded-lg shadow-md border border-white/40 max-w-3xl mx-auto text-left animate-fade-in">
                  <div className="flex items-center justify-between pb-2 mb-2 border-b border-gray-200 dark:border-gray-700">
                    <span className="text-xs font-semibold text-gray-700 dark:text-gray-300">
                      Laws starting with letter &ldquo;<strong>{activeLetter}</strong>&rdquo; ({lawsForActiveLetter.length})
                    </span>
                    <button
                      onClick={() => setActiveLetter(null)}
                      className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  {lawsForActiveLetter.length === 0 ? (
                    <p className="text-xs text-gray-500 py-2 text-center">
                      No laws found beginning with letter {activeLetter}.
                    </p>
                  ) : (
                    <div className="max-h-48 overflow-y-auto pr-1 space-y-1 text-xs">
                      {lawsForActiveLetter.map((lawItem, i) => (
                        <button
                          key={i}
                          type="button"
                          onClick={() => {
                            setSelectLaw(lawItem.value);
                            setActiveLetter(null);
                          }}
                          className={`w-full text-left px-2.5 py-1.5 rounded transition-colors ${
                            selectLaw === lawItem.value
                              ? 'bg-[#3d4a7a] text-white font-medium'
                              : 'text-gray-700 dark:text-gray-200 hover:bg-blue-50 dark:hover:bg-gray-700'
                          }`}
                        >
                          {lawItem.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

          </div>
        </div>

        {/* Right Column (3 cols): Search History Panel */}
        <div className="lg:col-span-3 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-xs p-4 flex flex-col h-full max-h-[460px]">
          <div className="flex items-center justify-between pb-3 border-b border-gray-100 dark:border-gray-700">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-[#3d4a7a] dark:text-blue-400" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-gray-800 dark:text-gray-200">
                Search History
              </h3>
            </div>
            {history.length > 0 && (
              <button
                type="button"
                onClick={handleClearHistory}
                className="text-gray-400 hover:text-red-600 transition-colors p-1"
                title="Clear all search history"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto space-y-2 pt-3 pr-1 scrollbar-thin">
            {history.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center text-gray-400">
                <Clock className="w-8 h-8 mb-2 stroke-1 opacity-50" />
                <p className="text-xs font-medium">No recent searches</p>
                <p className="text-[11px] text-gray-400 mt-0.5">Your searches will appear here for fast re-run</p>
              </div>
            ) : (
              history.map((item) => (
                <div
                  key={item.id}
                  onClick={() => handleSelectHistory(item)}
                  className="p-2.5 rounded-lg border border-gray-100 dark:border-gray-700 hover:border-[#3d4a7a]/50 hover:bg-blue-50/50 dark:hover:bg-gray-700/50 cursor-pointer transition-all group shadow-2xs"
                >
                  <div className="flex items-start justify-between gap-1.5 mb-1">
                    <span className="text-xs font-bold text-gray-800 dark:text-gray-200 line-clamp-2 leading-tight group-hover:text-[#3d4a7a]">
                      {item.title}
                    </span>
                    <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 px-1.5 py-0.5 rounded shrink-0">
                      {item.count} {item.count === 1 ? 'record' : 'records'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-gray-400">
                    <span>{item.date}</span>
                    <span>{item.timestamp}</span>
                  </div>
                </div>
              ))
            )}
          </div>

          {history.length > 0 && (
            <p className="text-[10px] text-center text-gray-400 pt-2 border-t border-gray-100 dark:border-gray-700">
              Click any query above to re-run instantly
            </p>
          )}
        </div>

      </div>

      {/* ── Search Results Area ─────────────────────────────────────────── */}
      {statuteResults !== null && (
        <div ref={resultsRef} className="mt-5 bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden animate-fade-in scroll-mt-6">
          
          {/* Results Header */}
          <div className="flex flex-wrap items-center justify-between px-5 py-3 border-b border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/60 gap-3">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-xs text-gray-700 dark:text-gray-200">
                Statute Provisions Search Results (Separated by Legal Block)
              </span>
            </div>

            <div className="flex items-center gap-2.5 flex-wrap">
              <div className="flex items-center gap-1.5 text-xs text-gray-500">
                <span>Show:</span>
                <select
                  value={itemsPerPage}
                  onChange={(e) => {
                    setItemsPerPage(Number(e.target.value));
                    setCurrentPage(1);
                  }}
                  className="px-2 py-1 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded text-xs font-medium text-gray-700 dark:text-gray-200 focus:outline-none"
                >
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={250}>250</option>
                </select>
              </div>
              <span className="px-2.5 py-1 bg-[#a8cfe0] text-[#1e3a5a] text-xs font-bold rounded-full">
                {flattenedRows.length} Legal Block Result{flattenedRows.length !== 1 ? 's' : ''} Found
              </span>
            </div>
          </div>

          {flattenedRows.length === 0 ? (
            <div className="text-center py-12 text-gray-400 dark:text-gray-500">
              <BookOpen className="w-10 h-10 mx-auto mb-2 text-gray-300 dark:text-gray-600" />
              <p className="text-sm font-medium">No Statute Provisions found matching this search criteria.</p>
              <p className="text-xs text-gray-400 mt-1">Try selecting a different Law or entering broader section / text keywords.</p>
              <button onClick={handleReset} className="mt-3 text-[#3d4a7a] dark:text-blue-400 hover:underline text-xs font-medium cursor-pointer">
                Clear and try another search
              </button>
            </div>
          ) : (
            <>
            <div className="w-full overflow-x-auto">
              <table className="w-full table-fixed text-[13px] text-left">
                <thead>
                  <tr className="bg-[#3d4a7a] text-white">
                    <th className="px-2 py-2.5 font-semibold w-[4%] text-center">#</th>
                    <th className="px-2.5 py-2.5 font-semibold w-[16%]">Law Name</th>
                    <th className="px-2.5 py-2.5 font-semibold w-[13%]">Chapter</th>
                    <th className="px-2.5 py-2.5 font-semibold w-[10%]">Section / Article</th>
                    <th className="px-2.5 py-2.5 font-semibold w-[38%]">Relevant Block Content</th>
                    <th className="px-2 py-2.5 font-semibold w-[10%] whitespace-nowrap">Latest Date</th>
                    <th className="px-2 py-2.5 font-semibold text-center w-[9%] whitespace-nowrap">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                  {paginatedRows.map((row, idx) => (
                    <tr key={row.rowKey || idx} className="hover:bg-blue-50/50 dark:hover:bg-gray-700/50 transition-colors">
                      <td className="px-2 py-3 text-gray-500 text-center align-top font-mono">{startIndex + idx + 1}</td>
                      
                      {/* Law Name */}
                      <td className="px-2.5 py-3 text-gray-800 dark:text-gray-100 font-bold align-top break-words leading-snug">
                        <div>
                          <span>{row.law}</span>
                          <span className="block text-[11px] text-gray-400 font-normal mt-0.5 font-mono">
                            SR #{row.srNumber} {row.totalBlocks > 1 ? `(Block ${row.blockIndex + 1} of ${row.totalBlocks})` : ''}
                          </span>
                        </div>
                      </td>

                      {/* Chapter */}
                      <td className="px-2.5 py-3 text-gray-600 dark:text-gray-300 align-top break-words">
                        {row.chapter || '—'}
                      </td>

                      {/* Section / Article */}
                      <td className="px-2.5 py-3 font-black text-brand-orange align-top break-words">
                        {String(row.section || '—').replace(/^section\s+/i, '')}
                      </td>

                      {/* Relevant Block Content */}
                      <td className="px-2.5 py-3 text-gray-700 dark:text-gray-200 align-top break-words">
                        <div className="space-y-1.5">
                          {row.sectionHeading && (
                            <p className="font-bold text-[13px] text-gray-900 dark:text-white leading-snug">
                              <Highlight text={row.sectionHeading} terms={[text, text2]} />
                            </p>
                          )}
                          {row.detail ? (
                            <div className="text-[13px] leading-relaxed line-clamp-3 bg-yellow-50/40 dark:bg-yellow-950/20 p-2 rounded border border-yellow-200/60 dark:border-yellow-900/40">
                              <Highlight text={row.detail.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()} terms={[text, text2]} />
                            </div>
                          ) : (
                            <p className="text-xs text-gray-400 italic">No substantive block provision text available</p>
                          )}
                        </div>
                      </td>

                      {/* Latest Applicable Date */}
                      <td className="px-2.5 py-3 text-gray-700 dark:text-gray-300 font-semibold whitespace-nowrap align-top">
                        {formatDisplayDate(row.fromDate)}
                      </td>

                      {/* View Action: Opens ONLY this selected legal block */}
                      <td className="px-2 py-3 text-center align-top">
                        <button
                          type="button"
                          onClick={() => handleRowViewAction(row)}
                          className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 bg-[#3d4a7a] hover:bg-[#2e3a6a] text-white text-xs font-semibold rounded transition-colors cursor-pointer shadow-xs"
                          title="View this legal block provision in new tab"
                        >
                          <Eye className="w-3.5 h-3.5 shrink-0" />
                          <span>View</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {totalBlockRows > itemsPerPage && (
              <Pagination
                currentPage={safePage}
                totalPages={totalPages}
                totalItems={totalBlockRows}
                itemsPerPage={itemsPerPage}
                onPageChange={(p) => setCurrentPage(Math.max(1, Math.min(totalPages, p)))}
              />
            )}
          </>
          )}

        </div>
      )}

      {/* ── Statute Details View Modal ───────────────────────────────────── */}
      <Modal
        isOpen={Boolean(viewStatute)}
        onClose={() => setViewStatute(null)}
        title="Statute Details"
        subtitle={`SR #${viewStatute?.srNumber || viewStatute?.id} • Section ${viewStatute?.section}`}
        icon={BookOpen}
      >
        {viewStatute && (
          <div className="space-y-4 text-sm text-gray-700 dark:text-gray-300">
            <div className="p-3 bg-gray-50 dark:bg-gray-800/80 rounded-lg border border-gray-200 dark:border-gray-700">
              <span className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">
                Law / Act
              </span>
              <p className="font-bold text-gray-900 dark:text-white text-base">
                {viewStatute.law}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="p-3 bg-gray-50 dark:bg-gray-800/80 rounded-lg border border-gray-200 dark:border-gray-700">
                <span className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">
                  Section
                </span>
                <p className="font-semibold text-gray-900 dark:text-white">
                  Section {viewStatute.section}
                </p>
              </div>
              <div className="p-3 bg-gray-50 dark:bg-gray-800/80 rounded-lg border border-gray-200 dark:border-gray-700">
                <span className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">
                  Department
                </span>
                <p className="font-semibold text-gray-900 dark:text-white">
                  {viewStatute.department || 'Tax'}
                </p>
              </div>
            </div>

            {(viewStatute.heading || viewStatute.sectionHeading) && (
              <div className="p-3 bg-gray-50 dark:bg-gray-800/80 rounded-lg border border-gray-200 dark:border-gray-700">
                <span className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">
                  Heading / Description
                </span>
                <p className="text-gray-800 dark:text-gray-200 leading-relaxed">
                  {viewStatute.heading || viewStatute.sectionHeading}
                </p>
              </div>
            )}

            {Array.isArray(viewStatute.blocks) && viewStatute.blocks.length > 0 && (
              <div className="space-y-3 pt-2">
                <h4 className="text-xs font-bold text-gray-600 dark:text-gray-400 uppercase tracking-wider">
                  Provisions & Details
                </h4>
                {viewStatute.blocks.map((b, bi) => (
                  <div key={bi} className="p-3.5 bg-gray-50 dark:bg-gray-800/60 rounded-lg border border-gray-200 dark:border-gray-700 text-xs">
                    {b.sectionHeading && (
                      <p className="font-bold text-gray-900 dark:text-white mb-1.5">{b.sectionHeading}</p>
                    )}
                    {b.detail && (
                      <div 
                        dangerouslySetInnerHTML={{ __html: formatWordDocumentDisplay(b.detail) }} 
                        className="word-document-content text-gray-700 dark:text-gray-300 leading-relaxed text-xs" 
                      />
                    )}
                    {Array.isArray(b.attachments) && b.attachments.length > 0 && (
                      <div className="mt-2.5 pt-2 border-t border-gray-200 dark:border-gray-700 flex flex-wrap gap-2">
                        {b.attachments.map((att, ai) => (
                          <button 
                            key={ai}
                            type="button"
                            onClick={() => downloadOrViewAttachment(att)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500/20 rounded text-[11px] font-medium transition-colors cursor-pointer"
                            title={`Download/view ${getAttachmentDisplayName(att)}`}
                          >
                            <Paperclip className="w-3 h-3 text-[#f15a24]" />
                            <span>{getAttachmentDisplayName(att)}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};

export default StatuteSearchPage;

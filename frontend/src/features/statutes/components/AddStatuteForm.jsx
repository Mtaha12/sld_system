import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { useForm, Controller, useFieldArray } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { X, CheckCircle2, Paperclip, ArrowLeft, ChevronLeft, ChevronRight, Loader2, Check, Plus, Trash2, Eye, AlertTriangle, Calendar } from 'lucide-react';

import Input from '../../../components/ui/Input';
import RichTextEditor from '../../../components/ui/RichTextEditor';
import FormSection from '../../../components/ui/FormSection';
import FormField from '../../../components/ui/FormField';
import FormFooter from '../../../components/ui/FormFooter';
import Modal from '../../../components/ui/Modal';
import Button from '../../../components/ui/Button';
import SearchableLawSelect from './SearchableLawSelect';
import SearchableSectionSelect from '../../../components/ui/SearchableSectionSelect';
import { statuteSchema } from '../validation/statuteSchema';
import { statuteService } from '../services/statuteService';
import { settingService } from '../../../services/settingService';
import { ALL_SECTIONS } from '../../../data/sections';
import { sortLawsWithPriority } from '../../../utils/priorityOrdering';
import { downloadOrViewAttachment, getAttachmentDisplayName } from '../../../utils/attachmentDownloader';

const formatDateForInput = (d) => {
  if (!d) return '';
  if (typeof d === 'string') {
    const trimmed = d.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const mdy = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (mdy) {
      return `${mdy[3]}-${mdy[1].padStart(2, '0')}-${mdy[2].padStart(2, '0')}`;
    }
  }
  const dateObj = new Date(d);
  if (isNaN(dateObj.getTime())) return '';
  const yyyy = dateObj.getFullYear();
  const mm = String(dateObj.getMonth() + 1).padStart(2, '0');
  const dd = String(dateObj.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
};

/* ── Compact inline file-chooser with View and Remove actions ─────── */
const CompactFileButton = ({ value, onChange }) => {
  const ref = useRef(null);
  const [isUploading, setIsUploading] = useState(false);
  const files = Array.isArray(value) ? value : (value ? [value] : []);

  const handleViewFile = (f) => {
    if (!f) return;
    downloadOrViewAttachment(f);
  };

  return (
    <div className="flex flex-col gap-1">
      <input
        ref={ref}
        type="file"
        multiple
        accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.txt,.csv,.xlsx"
        className="hidden"
        onChange={async (e) => {
          const incomingFiles = Array.from(e.target.files || []);
          if (incomingFiles.length === 0) return;
          setIsUploading(true);
          let uploaded = [];
          try {
            const uploadPromises = incomingFiles.map(async (file) => {
              try {
                const res = await statuteService.uploadAttachment(file);
                if (res?.success && res.url) {
                  return {
                    name: file.name,
                    originalName: file.name,
                    size: file.size,
                    type: file.type,
                    url: res.url
                  };
                }
              } catch (err) {
                console.warn('Statute attachment server upload error, fallback to data URL:', err);
              }
              const b64 = await new Promise(resolve => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = () => resolve('');
                reader.readAsDataURL(file);
              });
              return { name: file.name, size: file.size, type: file.type, url: b64 };
            });
            uploaded = await Promise.all(uploadPromises);
          } finally {
            setIsUploading(false);
          }
          const merged = [
            ...files,
            ...uploaded.filter(f => !files.some(x => (x.name || x) === f.name))
          ];
          onChange(merged);
          e.target.value = '';
        }}
      />
      <button
        type="button"
        disabled={isUploading}
        onClick={() => ref.current?.click()}
        className="flex items-center gap-1.5 px-3 h-[38px] w-full rounded-lg border border-theme-border bg-theme-surface hover:bg-theme-surface-alt text-xs font-medium text-theme-main transition-colors disabled:opacity-60 cursor-pointer"
      >
        {isUploading ? (
          <>
            <Loader2 className="w-3.5 h-3.5 text-brand-orange animate-spin shrink-0" />
            <span className="truncate">Uploading...</span>
          </>
        ) : (
          <>
            <Paperclip className="w-3.5 h-3.5 text-brand-orange shrink-0" />
            <span className="truncate">{files.length > 0 ? `${files.length} file${files.length > 1 ? 's' : ''}` : 'Choose File'}</span>
          </>
        )}
      </button>
      {files.length > 0 && (
        <div className="space-y-0.5 max-h-20 overflow-y-auto">
          {files.map((f, i) => {
            const fileName = getAttachmentDisplayName(f);
            return (
              <div key={i} className="flex items-center justify-between gap-1 px-2 py-0.5 rounded text-[10px] bg-theme-surface-alt border border-theme-border/60">
                <span className="truncate text-theme-muted max-w-[95px]" title={fileName}>{fileName}</span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleViewFile(f)}
                    className="text-brand-orange hover:text-orange-600 p-0.5 cursor-pointer"
                    title="View / Download file"
                  >
                    <Eye className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onChange(files.filter((_, j) => j !== i))}
                    className="text-theme-disabled hover:text-red-500 p-0.5 cursor-pointer"
                    title="Remove file"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

const AddStatuteForm = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const urlEditId = searchParams.get('editId') || searchParams.get('id');
  const editData = location.state?.statuteData;
  const [currentRecordId, setCurrentRecordId] = useState(editData?.id || editData?._id || urlEditId || null);
  const isEdit = Boolean(currentRecordId);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const handleDeleteRecord = async () => {
    if (!currentRecordId) return;
    setIsDeleting(true);
    try {
      await statuteService.deleteStatute(currentRecordId);
      navigate('/manage-statutes');
    } catch (err) {
      setLoadFeedback({
        type: 'notFound',
        message: err.message || 'Failed to delete record.'
      });
      setShowDeleteModal(false);
    } finally {
      setIsDeleting(false);
    }
  };
  const [showSuccess, setShowSuccess] = useState(false);
  const [submitError, setSubmitError] = useState(null);
  const [lawOptions, setLawOptions] = useState([]);
  const [sectionOptions, setSectionOptions] = useState(ALL_SECTIONS || []);

  const defaultValues = useMemo(() => {
    let cachedLaw = '';
    let cachedChapter = '';
    let cachedHeading = '';
    let cachedDept = 'Tax';

    if (!editData && !urlEditId) {
      try {
        const cached = localStorage.getItem('sld_last_statute_meta');
        if (cached) {
          const parsed = JSON.parse(cached);
          if (parsed && typeof parsed === 'object') {
            if (parsed.law) cachedLaw = parsed.law;
            if (parsed.chapter) cachedChapter = parsed.chapter;
            if (parsed.heading) cachedHeading = parsed.heading;
            if (parsed.department) cachedDept = parsed.department;
          }
        }
      } catch {}
    }

    return {
      srNumber: editData?.srNumber?.toString() || editData?.id?.toString() || '',
      department: editData?.department || cachedDept || 'Tax',
      chapter: editData?.chapter || cachedChapter || '',
      display: editData?.display?.toLowerCase() === 'no' ? 'no' : 'yes',
      status: editData?.display === 'No' ? 'inactive' : 'active',
      law: editData?.law || cachedLaw || '',
      section: editData?.section || '',
      heading: editData?.heading || cachedHeading || '',
      blocks: (() => {
        const empty1 = { id: 'new-block-1', sectionHeading: '', fromDate: '', toDate: '', detail: '', attachments: [] };
        if (!editData) return [empty1];
        
        const existingFilled = (editData?.blocks || []).filter(b => {
          const hasDetail = b.detail && b.detail.replace(/<[^>]*>?/gm, '').trim() !== '';
          const hasSectionHeading = b.sectionHeading && b.sectionHeading.trim() !== '';
          const hasFromDate = b.fromDate !== null && b.fromDate !== '';
          const hasToDate = b.toDate !== null && b.toDate !== '';
          const hasAttachments = b.attachments && b.attachments.length > 0;
          return hasDetail || hasSectionHeading || hasFromDate || hasToDate || hasAttachments;
        }).map((b, i) => ({
          id: b._id || `existing-${i}`,
          sectionHeading: b.sectionHeading || '',
          fromDate: formatDateForInput(b.fromDate),
          toDate: formatDateForInput(b.toDate),
          detail: b.detail || '',
          attachments: b.attachments || []
        }));
        
        return existingFilled.length > 0 ? existingFilled : [empty1];
      })()
    };
  }, [editData, urlEditId]);

  const [autoNewSr, setAutoNewSr] = useState(() => {
    const raw = editData?.srNumber || urlEditId;
    if (raw) {
      const parsed = parseInt(String(raw).replace(/\D+/g, ''), 10);
      if (!isNaN(parsed) && parsed > 0) return String(parsed + 1);
    }
    return '';
  });
  const [lastEntryDate, setLastEntryDate] = useState('');
  const [loadingStatute, setLoadingStatute] = useState(false);
  const [loadFeedback, setLoadFeedback] = useState(null);
  const isSaveAndNextRef = useRef(false);

  const {
    register,
    control,
    handleSubmit,
    setValue,
    getValues,
    reset,
    watch,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(statuteSchema),
    defaultValues,
  });

  useEffect(() => {
    if (location.state?.statuteData) {
      // Clear location state so advancing to next SR is never overridden by original editData
      window.history.replaceState({}, document.title);
    }
  }, []);

  const watchedSr = watch('srNumber');
  const watchedLaw = watch('law');
  const prevWatchedLawRef = useRef(null);

  // When Law is selected or changed, auto-fill Chapter, Heading, and Department from previous entry of that law (debounced)
  useEffect(() => {
    if (!watchedLaw || isEdit) return;
    const cleanLaw = String(watchedLaw).trim();
    if (!cleanLaw) return;

    const timer = setTimeout(() => {
      const lawChanged = prevWatchedLawRef.current !== null && prevWatchedLawRef.current.toLowerCase() !== cleanLaw.toLowerCase();
      prevWatchedLawRef.current = cleanLaw;

      statuteService.getLatestStatuteMeta(cleanLaw).then(meta => {
        if (!meta) return;
        if (meta.chapter && (lawChanged || !getValues('chapter'))) {
          setValue('chapter', meta.chapter, { shouldValidate: true, shouldDirty: false });
        }
        if (meta.heading && (lawChanged || !getValues('heading'))) {
          setValue('heading', meta.heading, { shouldValidate: true, shouldDirty: false });
        }
        if (meta.department && (lawChanged || !getValues('department') || getValues('department') === 'tax')) {
          setValue('department', meta.department.toLowerCase(), { shouldValidate: true, shouldDirty: false });
        }
      }).catch(err => {
        console.warn('Could not auto-fetch meta for law:', cleanLaw, err);
      });
    }, 300);

    return () => clearTimeout(timer);
  }, [watchedLaw, isEdit, setValue, getValues]);


  const loadStatuteBySr = React.useCallback(async (targetSr) => {
    const cleanSr = String(targetSr ?? getValues('srNumber') ?? '').trim();
    if (!cleanSr) return;

    setLoadingStatute(true);
    setLoadFeedback(null);

    try {
      const data = await statuteService.getStatuteById(cleanSr);
      if (data) {
        setCurrentRecordId(data._id || data.id);
        const newBlocks = (Array.isArray(data.blocks) && data.blocks.length > 0)
          ? data.blocks.map((b, i) => ({
              id: b._id || `existing-${i}-${Date.now()}`,
              sectionHeading: b.sectionHeading || '',
              fromDate: formatDateForInput(b.fromDate),
              toDate: formatDateForInput(b.toDate),
              detail: b.detail || '',
              attachments: b.attachments || []
            }))
          : [{ id: `new-block-${Date.now()}-1`, sectionHeading: '', fromDate: '', toDate: '', detail: '', attachments: [] }];

        reset({
          srNumber: String(data.srNumber || cleanSr),
          department: data.department?.toLowerCase() || 'tax',
          chapter: data.chapter || '',
          display: data.display?.toLowerCase() === 'no' ? 'no' : 'yes',
          status: data.display === 'No' ? 'inactive' : 'active',
          law: data.law || '',
          section: data.section || '',
          heading: data.heading || '',
          blocks: newBlocks
        });

        const curSrNum = parseInt(String(data.srNumber || cleanSr).replace(/\D+/g, ''), 10);
        if (!isNaN(curSrNum) && curSrNum > 0) {
          setAutoNewSr(prev => {
            const prevNum = parseInt(prev || '0', 10);
            return (isNaN(prevNum) || prevNum <= curSrNum) ? String(curSrNum + 1) : prev;
          });
        }

        if (data?.dated) {
          setLastEntryDate(data.dated);
        } else if (data?.blocks?.[0]?.fromDate) {
          setLastEntryDate(formatDateForInput(data.blocks[0].fromDate));
        } else if (data?.blocks?.[0]?.toDate) {
          setLastEntryDate(formatDateForInput(data.blocks[0].toDate));
        }

        try {
          localStorage.setItem('sld_last_statute_meta', JSON.stringify({
            law: data.law || '',
            chapter: data.chapter || '',
            heading: data.heading || '',
            department: data.department?.toLowerCase() || 'tax'
          }));
        } catch {}

        setLoadFeedback({
          type: 'success',
          message: `SR #${cleanSr} loaded: ${data.heading ? (data.heading.slice(0, 32) + '...') : (data.law || 'Statute Record')}`
        });
      }
    } catch (err) {
      console.warn(`[Statute Load] SR #${cleanSr} lookup notice:`, err?.response?.data?.message || err.message);
      // Not found in database — keep SR and allow creating new record
      setCurrentRecordId(null);
      reset({
        srNumber: cleanSr,
        department: getValues('department') || 'tax',
        chapter: getValues('chapter') || '',
        display: 'yes',
        status: 'active',
        law: getValues('law') || '',
        section: '',
        heading: getValues('heading') || '',
        blocks: [
          {
            id: `new-block-${Date.now()}-1`,
            sectionHeading: '',
            fromDate: getValues('blocks.0.fromDate') || formatDateForInput(lastEntryDate) || '',
            toDate: '',
            detail: '',
            attachments: []
          }
        ]
      });

      setLoadFeedback({
        type: 'notFound',
        message: `SR #${cleanSr} not found in database. Ready to create new statute.`
      });
    } finally {
      setLoadingStatute(false);
      setTimeout(() => setLoadFeedback(null), 6000);
    }
  }, [getValues, reset]);

  const handleStepSr = (delta) => {
    const rawVal = getValues('srNumber');
    const currentNum = parseInt(rawVal || '1', 10);
    const nextNum = Math.max(1, (isNaN(currentNum) ? 1 : currentNum) + delta);
    setValue('srNumber', String(nextNum));
    loadStatuteBySr(nextNum);
  };

  useEffect(() => {
    let isMounted = true;
    Promise.all([
      statuteService.getDistinctLaws().catch(() => []),
      settingService.getLaws({ status: 'active', limit: 10000 }).catch(() => ({ data: [] }))
    ]).then(([statuteLaws, settingsRes]) => {
      if (!isMounted) return;
      const settingsLaws = Array.isArray(settingsRes?.data) ? settingsRes.data.map(l => l.name).filter(Boolean) : [];
      const distinctStatuteLaws = Array.isArray(statuteLaws) ? statuteLaws.filter(Boolean) : [];
      const seen = new Set();
      const unique = [];
      for (const raw of [...settingsLaws, ...distinctStatuteLaws]) {
        const clean = String(raw).trim();
        const key = clean.toLowerCase();
        if (clean && !seen.has(key)) {
          seen.add(key);
          unique.push(clean);
        }
      }
      setLawOptions(sortLawsWithPriority(unique));
    }).catch(err => {
      console.warn('Could not load dynamic laws for AddStatuteForm:', err);
    });

    // Load custom dynamic sections in background without blocking initial form render
    setTimeout(() => {
      if (!isMounted) return;
      settingService.getSections({ status: 'active', limit: 2000 })
        .then(res => {
          if (isMounted && res?.data && Array.isArray(res.data) && res.data.length > 0) {
            const names = res.data.map(s => s.name).filter(Boolean);
            const combined = Array.from(new Set([...names, ...(ALL_SECTIONS || [])])).sort((a, b) =>
              String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })
            );
            setSectionOptions(combined);
          }
        })
        .catch(err => {
          console.warn('Could not load dynamic sections for AddStatuteForm:', err);
        });
    }, 100);

    // Unconditionally fetch system's next auto-generated SR # so Auto New SR # is never stuck on 'Generating...'
    statuteService.getNextSr()
      .then(res => {
        if (!isMounted) return;
        if (res?.nextSr) {
          const fetchedNext = String(res.nextSr);
          setAutoNewSr(fetchedNext);
          if (!isEdit && !editData?.srNumber && !urlEditId) {
            if (!getValues('srNumber') || getValues('srNumber') === '1') {
              setValue('srNumber', fetchedNext, { shouldValidate: true });
            }
          }
        }
        if (res?.lastEntry?.lastEntryDate) {
          setLastEntryDate(res.lastEntry.lastEntryDate);
        }
      })
      .catch(err => {
        console.warn('Could not auto-fetch next Statute SR #:', err);
      });

    // Load record if opened via URL editId in a new tab
    if (urlEditId && !editData) {
      statuteService.getStatuteById(urlEditId)
        .then(rec => {
          if (isMounted && rec) {
            setCurrentRecordId(rec.mongoId || rec._id || rec.id);
            if (rec.srNumber) {
              setValue('srNumber', String(rec.srNumber));
              const curSrNum = parseInt(String(rec.srNumber).replace(/\D+/g, ''), 10);
              if (!isNaN(curSrNum) && curSrNum > 0) {
                setAutoNewSr(prev => {
                  const prevNum = parseInt(prev || '0', 10);
                  return (isNaN(prevNum) || prevNum <= curSrNum) ? String(curSrNum + 1) : prev;
                });
              }
            }
            if (rec.law) setValue('law', rec.law);
            if (rec.chapter) setValue('chapter', rec.chapter);
            if (rec.section) setValue('section', rec.section);
            if (rec.heading) setValue('heading', rec.heading);
            if (rec.department) setValue('department', rec.department.toLowerCase());
            if (Array.isArray(rec.blocks) && rec.blocks.length > 0) {
              const formattedBlocks = rec.blocks.map((b, i) => ({
                id: b._id || `existing-${i}`,
                sectionHeading: b.sectionHeading || '',
                fromDate: formatDateForInput(b.fromDate),
                toDate: formatDateForInput(b.toDate),
                detail: b.detail || '',
                attachments: b.attachments || []
              }));
              setValue('blocks', formattedBlocks);
            }
          }
        })
        .catch(err => console.warn('Could not load statute by editId:', err));
    }

    // Prefill Chapter, Law, Heading and assign next SR # from previous entry when adding a new statute
    if (!isEdit && !editData && !urlEditId) {
      const LAST_STATUTE_KEY = 'sld_last_statute_meta';

      // 1. Instant 0ms cache prefill
      try {
        const cached = localStorage.getItem(LAST_STATUTE_KEY);
        if (cached) {
          const parsed = JSON.parse(cached);
          if (parsed && typeof parsed === 'object') {
            if (parsed.law && !getValues('law')) setValue('law', parsed.law, { shouldValidate: true });
            if (parsed.chapter && !getValues('chapter')) setValue('chapter', parsed.chapter, { shouldValidate: true });
            if (parsed.heading && !getValues('heading')) setValue('heading', parsed.heading, { shouldValidate: true });
            if (parsed.department && !getValues('department')) setValue('department', parsed.department.toLowerCase());
          }
        }
      } catch {}

      // 2. Fetch fresh nextSr, latestMeta, and recent statutes from DB
      Promise.allSettled([
        statuteService.getNextSr(),
        statuteService.getLatestStatuteMeta(),
        statuteService.getStatutes({ limit: 5 })
      ]).then(async ([nextSrRes, latestMetaRes, listRes]) => {
        if (!isMounted) return;

        const nextData = nextSrRes.status === 'fulfilled' ? nextSrRes.value : null;
        const metaData = latestMetaRes.status === 'fulfilled' ? latestMetaRes.value : null;
        const listData = listRes.status === 'fulfilled' && Array.isArray(listRes.value) ? listRes.value : [];

        // Determine next SR #
        let resolvedNextSr = nextData?.nextSr ? String(nextData.nextSr) : '';
        let latestSrNum = nextData?.latestSr || 0;

        if (!resolvedNextSr && listData.length > 0) {
          const topInList = listData[0];
          const topSr = parseInt(topInList?.srNumber || topInList?.id || '0', 10);
          if (topSr > 0) {
            latestSrNum = topSr;
            resolvedNextSr = String(topSr + 1);
          }
        }

        if (resolvedNextSr) {
          setAutoNewSr(resolvedNextSr);
          if (!getValues('srNumber') || getValues('srNumber') === '1') {
            setValue('srNumber', resolvedNextSr, { shouldValidate: true });
          }
        }

        // Determine previous entry values
        let foundLaw = nextData?.lastEntry?.law || metaData?.law || '';
        let foundChapter = nextData?.lastEntry?.chapter || metaData?.chapter || '';
        let foundHeading = nextData?.lastEntry?.heading || metaData?.heading || '';
        let foundDept = nextData?.lastEntry?.department || metaData?.department || 'tax';
        let foundDate = nextData?.lastEntry?.fromDate || nextData?.lastEntry?.lastEntryDate || metaData?.lastEntryDate || '';

        // Fallback to recent statutes list if any field remains blank
        if ((!foundDate || !foundLaw || !foundChapter || !foundHeading) && listData.length > 0) {
          for (const item of listData) {
            if (!foundDate && item.blocks?.[0]?.fromDate) foundDate = formatDateForInput(item.blocks[0].fromDate);
            if (!foundDate && item.dated) foundDate = item.dated;
            if (!foundLaw && item.law) foundLaw = item.law;
            if (!foundChapter && item.chapter) foundChapter = item.chapter;
            if (!foundHeading && (item.heading || item.sectionHeading)) foundHeading = item.heading || item.sectionHeading;
            if (!foundDept && item.department) foundDept = item.department;
          }
        }
        const normalizedFirstBlockDate = formatDateForInput(nextData?.lastEntry?.fromDate || foundDate);
        if (foundDate) {
          setLastEntryDate(foundDate);
        }
        if (normalizedFirstBlockDate && !getValues('blocks.0.fromDate')) {
          setValue('blocks.0.fromDate', normalizedFirstBlockDate, { shouldValidate: false, shouldDirty: false });
        }

        // Fallback to specific previous SR record if known
        if ((!foundLaw || !foundChapter || !foundHeading) && latestSrNum > 0) {
          try {
            const prevRecord = await statuteService.getStatuteById(latestSrNum);
            if (prevRecord) {
              if (!foundLaw && prevRecord.law) foundLaw = prevRecord.law;
              if (!foundChapter && prevRecord.chapter) foundChapter = prevRecord.chapter;
              if (!foundHeading && (prevRecord.heading || prevRecord.sectionHeading)) {
                foundHeading = prevRecord.heading || prevRecord.sectionHeading;
              }
              if (!foundDept && prevRecord.department) foundDept = prevRecord.department;
            }
          } catch {}
        }

        // Apply to form
        if (foundLaw && !getValues('law')) {
          setValue('law', foundLaw, { shouldValidate: true, shouldDirty: false });
        }
        if (foundChapter && !getValues('chapter')) {
          setValue('chapter', foundChapter, { shouldValidate: true, shouldDirty: false });
        }
        if (foundHeading && !getValues('heading')) {
          setValue('heading', foundHeading, { shouldValidate: true, shouldDirty: false });
        }
        if (foundDept && !getValues('department')) {
          setValue('department', foundDept.toLowerCase(), { shouldValidate: true, shouldDirty: false });
        }

        // Persist to localStorage cache
        if (foundLaw || foundChapter || foundHeading) {
          try {
            localStorage.setItem(LAST_STATUTE_KEY, JSON.stringify({
              law: foundLaw || '',
              chapter: foundChapter || '',
              heading: foundHeading || '',
              department: foundDept || 'tax'
            }));
          } catch {}
        }
      }).catch(err => {
        console.warn('Could not auto-fetch previous statute metadata:', err);
      });
    }

    return () => { isMounted = false; };
  }, [isEdit, editData, urlEditId, setValue, reset, getValues]);



  const sectionSelectOptions = useMemo(() => [
    { value: '', label: 'Select Section' },
    ...sectionOptions.map(s => ({
      value: String(s),
      label: String(s).startsWith('Section') ? String(s) : `Section ${s}`
    }))
  ], [sectionOptions]);

  const { fields: blockFields, append, insert, remove } = useFieldArray({
    control,
    name: 'blocks'
  });

  const onSubmit = async (data) => {
    setSubmitError(null);
    // Strip empty blocks before saving
    data.blocks = data.blocks.filter(b => {
      const hasDetail = b.detail && b.detail.replace(/<[^>]*>?/gm, '').trim() !== '';
      const hasSectionHeading = b.sectionHeading && b.sectionHeading.trim() !== '';
      const hasFromDate = b.fromDate !== null && b.fromDate !== '';
      const hasToDate = b.toDate !== null && b.toDate !== '';
      const hasAttachments = b.attachments && b.attachments.length > 0;
      return hasDetail || hasSectionHeading || hasFromDate || hasToDate || hasAttachments;
    });

    try {
      const targetSr = String(data.srNumber ?? getValues('srNumber') ?? '').trim();
      let targetId = currentRecordId;

      if (!targetId && targetSr) {
        try {
          const existing = await statuteService.getStatuteById(targetSr);
          if (existing?.id || existing?._id) {
            targetId = existing.id || existing._id;
            setCurrentRecordId(targetId);
          }
        } catch {
          // not found as existing record
        }
      }

      const payload = {
        ...data,
        srNumber: targetSr || data.srNumber
      };

      const isNext = isSaveAndNextRef.current;
      isSaveAndNextRef.current = false;
      const isNewRecord = !targetId;

      if (targetId) {
        await statuteService.updateStatute(targetId || targetSr, payload);
        setShowSuccess(true);
      } else {
        const created = await statuteService.createStatute(payload);
        if (created?.data?._id || created?._id || created?.data?.id || created?.id) {
          targetId = created?.data?._id || created?._id || created?.data?.id || created?.id;
          setCurrentRecordId(targetId);
        }
        setShowSuccess(true);
      }

      if (isNext) {
        // Move to NEXT statute: current SR # + 1 so user can keep moving to next statute repeatedly
        const currentSrNum = parseInt(targetSr || '1', 10);
        const nextSrNum = Math.max(1, (isNaN(currentSrNum) ? 1 : currentSrNum) + 1);
        const nextSr = String(nextSrNum);
        setValue('srNumber', nextSr);
        await loadStatuteBySr(nextSr);
        setLoadFeedback({
          type: 'success',
          message: `${!isNewRecord ? 'Updated' : 'Saved'}! Advanced to Statute SR #${nextSr}.`
        });
      } else {
        try {
          localStorage.setItem('sld_last_statute_meta', JSON.stringify({
            law: data.law || '',
            chapter: data.chapter || '',
            heading: data.heading || '',
            department: data.department || 'tax'
          }));
        } catch {}

        if (isNewRecord) {
          let nextSr = '';
          let nextFromDate = formatDateForInput(data?.blocks?.[0]?.fromDate || '');
          try {
            const res = await statuteService.getNextSr();
            const currentSrNum = parseInt(targetSr || '1', 10);
            nextSr = res?.nextSr ? String(res.nextSr) : String(isNaN(currentSrNum) ? 1 : currentSrNum + 1);
            if (!nextFromDate) {
              nextFromDate = formatDateForInput(res?.lastEntry?.fromDate || res?.lastEntry?.lastEntryDate || '');
            }
            if (res?.lastEntry?.lastEntryDate || nextFromDate) {
              setLastEntryDate(res?.lastEntry?.lastEntryDate || nextFromDate);
            }
          } catch {
            const currentSrNum = parseInt(data.srNumber || '1', 10);
            nextSr = String(isNaN(currentSrNum) ? 1 : currentSrNum + 1);
            if (nextFromDate) {
              setLastEntryDate(nextFromDate);
            }
          }
          const finalFirstBlockDate = nextFromDate || formatDateForInput(lastEntryDate) || '';
          setAutoNewSr(nextSr);
          setCurrentRecordId(null);
          reset({
            srNumber: nextSr,
            department: getValues('department') || 'tax',
            chapter: getValues('chapter') || '',
            display: 'yes',
            status: 'active',
            law: getValues('law') || '',
            section: '',
            heading: getValues('heading') || '',
            blocks: [
              { id: `new-block-${Date.now()}-1`, sectionHeading: '', fromDate: finalFirstBlockDate, toDate: '', detail: '', attachments: [] }
            ]
          });
        }
      }

      setTimeout(() => {
        setShowSuccess(false);
      }, 3500);
    } catch (error) {
      console.error('Submission error:', error);
      const msg = error?.response?.data?.message || error?.message || 'Error saving statute record. Please check the values and try again.';
      setSubmitError(msg);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return (
    <div className="flex flex-col bg-theme-surface relative">
      
      <div className="p-4">
        
        {submitError && (
          <div className="mb-6 p-4 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded-xl flex items-center justify-between text-red-700 dark:text-red-400 animate-fade-in shadow-xs">
            <div className="flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 shrink-0 text-red-500" />
              <div>
                <p className="font-bold text-sm">Submission Error</p>
                <p className="text-xs mt-0.5">{submitError}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSubmitError(null)}
              className="text-red-500 hover:text-red-700 dark:hover:text-red-300 p-1 rounded-lg cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {showSuccess && (
          <div className="mb-6 p-4 bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-800 rounded-xl flex items-center justify-between text-green-700 dark:text-green-400 animate-fade-in">
            <div className="flex items-center gap-3">
              <CheckCircle2 className="w-5 h-5" />
              <span className="font-medium">
                SUCCESS: {isEdit ? 'Record updated successfully.' : 'Record added successfully. Ready for new entry.'}
              </span>
            </div>
            <button type="button" onClick={() => setShowSuccess(false)}>
              <X className="w-4 h-4 hover:text-green-900 dark:hover:text-green-200" />
            </button>
          </div>
        )}

        {/* Top Action Bar: Clean header with Back, Update + Next / Save + Next, and Save/Update Record */}
        <div className="sticky top-0 z-30 mb-4 flex items-center justify-between bg-theme-surface/95 border border-theme-border px-4 py-3 rounded-xl shadow-md backdrop-blur-md">
          <div className="text-xs text-theme-muted font-medium flex items-center gap-2">
            <button
              type="button"
              onClick={() => navigate('/manage-statutes')}
              className="px-2.5 py-1.5 -ml-1 text-theme-muted hover:text-theme-main hover:bg-theme-surface border border-theme-border rounded-lg transition-colors flex items-center gap-1.5 font-semibold text-xs cursor-pointer shadow-xs mr-1"
              title="Back to Statutes list"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back</span>
            </button>
            <span className="font-bold text-theme-main text-sm">{isEdit ? 'Edit Statute Record' : 'Add New Statute Record'}</span>
            {watchedSr && <span className="text-brand-orange font-semibold">SR #{watchedSr}</span>}
            {lastEntryDate && (
              <span className="hidden md:inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60 ml-1">
                <Calendar className="w-3 h-3 text-blue-500" />
                <span>Date of Last Entry: <strong>{lastEntryDate}</strong></span>
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {isEdit && (
              <button
                type="button"
                disabled={isSubmitting || isDeleting}
                onClick={() => setShowDeleteModal(true)}
                className="px-3 py-1.5 text-xs font-bold text-red-600 hover:text-red-700 bg-red-50 hover:bg-red-100 dark:bg-red-950/30 dark:hover:bg-red-900/40 border border-red-300 dark:border-red-800 rounded-lg shadow-xs cursor-pointer flex items-center gap-1.5 transition-all active:scale-95 disabled:opacity-50 mr-1"
                title="Delete this statute record"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>
            )}
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                isSaveAndNextRef.current = true;
                const form = document.getElementById('statute-form');
                if (form) {
                  if (form.requestSubmit) form.requestSubmit();
                  else form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
                }
              }}
              className="px-3.5 py-1.5 text-xs font-bold text-brand-orange bg-theme-surface hover:bg-theme-surface-alt border border-brand-orange/40 rounded-lg shadow-xs cursor-pointer flex items-center gap-1.5 transition-all active:scale-95 disabled:opacity-50"
              title={isEdit ? "Update this statute and advance to next SR #" : "Save this statute and advance to next SR #"}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{isSubmitting ? 'Saving...' : (isEdit ? 'Update + Next' : 'Save + Next')}</span>
            </button>

            <button
              type="submit"
              form="statute-form"
              onClick={() => { isSaveAndNextRef.current = false; }}
              disabled={isSubmitting}
              className="px-4 py-1.5 text-xs font-bold text-white bg-gradient-to-r from-brand-orange to-[#d44e35] hover:from-[#d44e35] hover:to-[#b33e28] rounded-lg shadow-md cursor-pointer flex items-center gap-1.5 transition-all active:scale-95 disabled:opacity-50"
            >
              <span>{isSubmitting ? 'Saving...' : (isEdit ? 'Update Record' : 'Save Record')}</span>
            </button>
          </div>
        </div>

        <form 
          id="statute-form" 
          onSubmit={handleSubmit(onSubmit)} 
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA') {
              e.preventDefault();
              if (e.target.name === 'srNumber') {
                loadStatuteBySr(e.target.value);
              }
            }
          }}
          className="space-y-3"
        >

          {/* Record Information */}
          <FormSection compact>

            {/* Top row: Auto New SR # · Date of Last Entry · Load SR # · Chapter · Department */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end mb-3">
              
              {/* Auto New SR # (Non-editable) Generate Block */}
              <div className="sm:col-span-2 col-span-12">
                <FormField label="Auto New SR #">
                  <input
                    type="text"
                    readOnly
                    value={
                      autoNewSr 
                        ? `SR #${autoNewSr}` 
                        : (watchedSr ? `SR #${(parseInt(String(watchedSr).replace(/\D+/g, ''), 10) || 0) + 1 || watchedSr}` : 'Generating...')
                    }
                    className="w-full h-[38px] px-3 rounded-lg border border-theme-border/80 bg-theme-surface-alt/70 text-brand-orange font-mono font-bold text-xs select-all cursor-default focus:outline-none shadow-inner"
                    title="System Auto-Generated New Serial Number (Non-Editable)"
                  />
                </FormField>
              </div>

              {/* Date of Last Entry (Read-only / Reference) */}
              <div className="sm:col-span-2 col-span-12">
                <FormField label="Date of Last Entry">
                  <div className="relative">
                    <input
                      type="text"
                      readOnly
                      value={lastEntryDate || '—'}
                      className="w-full h-[38px] px-3 pr-8 rounded-lg border border-theme-border/80 bg-theme-surface-alt/70 text-theme-main font-mono font-medium text-xs select-all cursor-default focus:outline-none shadow-inner"
                      placeholder="mm/dd/yyyy"
                      title="Date of the last entered statute record"
                    />
                    <div className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-theme-muted">
                      <Calendar className="w-3.5 h-3.5 text-theme-muted/70" />
                    </div>
                  </div>
                </FormField>
              </div>

              {/* Reduced size Load SR # Block */}
              <div className="sm:col-span-3 col-span-12">
                <FormField label="Load SR #" required>
                  <div className="flex items-center gap-1">
                    <div className="relative flex-1">
                      <Controller
                        control={control}
                        name="srNumber"
                        render={({ field }) => (
                          <Input
                            variant="light"
                            inputSize="sm"
                            placeholder="e.g. 9339"
                            error={errors.srNumber}
                            value={field.value ?? ''}
                            onChange={(e) => {
                              const val = e.target.value.replace(/\D/g, '');
                              field.onChange(val);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                loadStatuteBySr();
                              }
                            }}
                          />
                        )}
                      />
                      {loadingStatute && (
                        <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-orange" />
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        title="Previous SR"
                        onClick={() => handleStepSr(-1)}
                        disabled={loadingStatute}
                        className="p-1 h-[34px] w-[30px] flex items-center justify-center rounded-lg border border-theme-border bg-theme-surface hover:bg-theme-surface-alt text-theme-muted hover:text-theme-main transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Next SR"
                        onClick={() => handleStepSr(1)}
                        disabled={loadingStatute}
                        className="p-1 h-[34px] w-[30px] flex items-center justify-center rounded-lg border border-theme-border bg-theme-surface hover:bg-theme-surface-alt text-theme-muted hover:text-theme-main transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => loadStatuteBySr()}
                        disabled={loadingStatute}
                        className="h-[34px] text-xs px-2 border border-brand-orange/40 text-brand-orange hover:bg-brand-orange/10 rounded-lg font-semibold cursor-pointer disabled:opacity-50"
                      >
                        {loadingStatute ? <Loader2 className="w-3 h-3 animate-spin" /> : 'Load'}
                      </button>
                    </div>
                  </div>
                  {loadFeedback && (
                    <div className={`mt-1.5 text-[11px] font-medium flex items-center gap-1 transition-all ${
                      loadFeedback.type === 'success' ? 'text-green-600 dark:text-green-400' :
                      loadFeedback.type === 'notFound' ? 'text-amber-600 dark:text-amber-400' :
                      'text-red-500'
                    }`}>
                      {loadFeedback.type === 'success' && <Check className="w-3.5 h-3.5 shrink-0" />}
                      <span className="truncate">{loadFeedback.message}</span>
                    </div>
                  )}
                </FormField>
              </div>

              {/* Chapter */}
              <div className="sm:col-span-3 col-span-12">
                <FormField label="Chapter">
                  <Controller
                    control={control}
                    name="chapter"
                    render={({ field }) => (
                      <Input
                        variant="light"
                        inputSize="sm"
                        placeholder="e.g. CHAPTER-XIX"
                        error={errors.chapter}
                        value={field.value ?? ''}
                        onChange={field.onChange}
                      />
                    )}
                  />
                </FormField>
              </div>

              {/* Department */}
              <div className="sm:col-span-2 col-span-12">
                <FormField label="Department">
                  <Controller
                    control={control}
                    name="department"
                    render={({ field }) => (
                      <Input
                        variant="light"
                        inputSize="sm"
                        placeholder="e.g. Tax"
                        error={errors.department}
                        value={field.value ?? 'Tax'}
                        onChange={field.onChange}
                      />
                    )}
                  />
                </FormField>
              </div>
            </div>

            {/* Middle row: Law/Statute · Section */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end mb-3">
              <div className="sm:col-span-9 col-span-12">
                <FormField label="Law/Statute">
                  <Controller
                    control={control}
                    name="law"
                    render={({ field }) => (
                      <SearchableLawSelect
                        value={field.value}
                        onChange={field.onChange}
                        options={lawOptions}
                        error={Boolean(errors.law)}
                        placeholder="Select or enter Law/Statute..."
                      />
                    )}
                  />
                </FormField>
              </div>
              <div className="sm:col-span-3 col-span-12">
                <FormField label="Section">
                  <Controller
                    control={control}
                    name="section"
                    render={({ field }) => (
                      <SearchableSectionSelect
                        value={field.value}
                        onChange={field.onChange}
                        options={sectionOptions}
                        error={Boolean(errors.section)}
                        placeholder="Type or select section #..."
                        inputSize="sm"
                      />
                    )}
                  />
                </FormField>
              </div>
            </div>

            {/* Bottom row: Heading — full width with double size (rows=6) */}
            <div>
              <FormField label="Heading">
                <Controller
                  control={control}
                  name="heading"
                  render={({ field }) => (
                    <textarea
                      rows={6}
                      className="w-full px-3 py-2 border border-theme-border rounded-lg text-sm focus:outline-none focus:border-brand-orange focus:ring-1 focus:ring-brand-orange shadow-sm resize-y text-theme-main bg-theme-surface min-h-[130px]"
                      placeholder="Enter heading..."
                      value={field.value ?? ''}
                      onChange={field.onChange}
                    />
                  )}
                />
              </FormField>
            </div>

          </FormSection>

          {/* Repeatable Content Blocks */}
          <FormSection compact>
            <div className="space-y-4">
              {blockFields.map((block, index) => (
                <div key={block.id} className="bg-theme-surface border border-theme-border rounded-xl p-3 sm:p-4 relative shadow-2xs">

                  {/* Block header badge & actions */}
                  <div className="flex items-center gap-1.5 absolute top-2 right-2 z-10">
                    {blockFields.length > 1 && (
                      <button
                        type="button"
                        onClick={() => remove(index)}
                        className="p-1 rounded-md text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 border border-red-200 dark:border-red-900 cursor-pointer transition-colors"
                        title="Remove this block"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <span className="bg-theme-surface-alt border border-theme-border text-theme-muted px-2 py-0.5 rounded text-[10px] font-bold tracking-wider">
                      BLOCK {index + 1}
                    </span>
                  </div>

                  {/* Section Heading — full width */}
                  <div className="mb-2.5 pt-5 sm:pt-3">
                    <FormField label="Section Heading">
                      <Input
                        variant="light"
                        inputSize="sm"
                        placeholder="Enter section heading..."
                        error={errors.blocks?.[index]?.sectionHeading}
                        {...register(`blocks.${index}.sectionHeading`)}
                      />
                    </FormField>
                  </div>

                  {/* From Date · To Date · Attachment on TOP of every block after Section Heading */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end mb-3">
                    <FormField label="From Date">
                      <Input
                        type="date"
                        variant="light"
                        inputSize="sm"
                        error={errors.blocks?.[index]?.fromDate}
                        {...register(`blocks.${index}.fromDate`)}
                      />
                    </FormField>

                    <FormField label="To Date">
                      <Input
                        type="date"
                        variant="light"
                        inputSize="sm"
                        error={errors.blocks?.[index]?.toDate}
                        {...register(`blocks.${index}.toDate`)}
                      />
                    </FormField>

                    <FormField label="Attachment">
                      <Controller
                        control={control}
                        name={`blocks.${index}.attachments`}
                        render={({ field }) => (
                          <CompactFileButton value={field.value} onChange={field.onChange} />
                        )}
                      />
                    </FormField>
                  </div>

                  {/* Detail editor fills full width */}
                  <div className="flex flex-col min-h-[240px]">
                    <FormField label="Detail" className="flex-1 flex flex-col">
                      <div className="flex-1 relative z-0">
                        <Controller
                          control={control}
                          name={`blocks.${index}.detail`}
                          render={({ field }) => (
                            <RichTextEditor
                              name={`statute_block_${index}`}
                              value={field.value}
                              onChange={field.onChange}
                              minHeight={240}
                            />
                          )}
                        />
                      </div>
                    </FormField>
                  </div>

                </div>
              ))}
            </div>

            {/* Bottom Add Detail Block button */}
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => append({ id: `block-${Date.now()}-${Math.random()}`, sectionHeading: '', fromDate: '', toDate: '', detail: '', attachments: [] })}
                className="px-4 py-2 rounded-lg text-xs font-bold bg-brand-orange/10 hover:bg-brand-orange/20 text-brand-orange border border-brand-orange/40 flex items-center gap-1.5 cursor-pointer shadow-xs transition-all active:scale-95"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>+ Add New Detail Block</span>
              </button>
            </div>
          </FormSection>

        </form>
      </div>

      <FormFooter 
        formId="statute-form"
        onCancel={() => navigate('/manage-statutes')}
        isSubmitting={isSubmitting}
        showSaveAndNext={true}
        onSaveAndNext={() => { isSaveAndNextRef.current = true; }}
        saveAndNextText={isEdit ? "Update + Next" : "Save + Next"}
        submitText={isEdit ? "Update Record" : "Save Record"}
      />

    </div>
  );
};

export default AddStatuteForm;


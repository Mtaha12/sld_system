import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  Eye, 
  Pencil, 
  Trash2, 
  CalendarClock, 
  X, 
  ArrowUpDown, 
  ArrowUp,
  ArrowDown,
  AlertTriangle, 
  CheckCircle2, 
  FileText,
  ExternalLink,
  FileDown
} from 'lucide-react';
import Button from '../../../components/ui/Button';
import DatePicker from '../../../components/ui/DatePicker';
import Modal from '../../../components/ui/Modal';
import SquareLoader from '../../../components/ui/SquareLoader';
import Pagination from '../../../components/ui/Pagination';
import { statuteService } from '../services/statuteService';
import { compareSections } from '../../../utils/sectionComparator';
import { sortLawsWithPriority } from '../../../utils/priorityOrdering';
import { downloadOrViewAttachment, getAttachmentDisplayName } from '../../../utils/attachmentDownloader';

const TableHeader = ({ title, sortKey, sortConfig, onSort, className }) => {
  const isSorted = sortConfig?.key === sortKey;
  const direction = isSorted ? sortConfig.direction : null;

  return (
    <th 
      onClick={() => sortKey && onSort?.(sortKey)}
      className={`px-6 py-4 font-medium align-top select-none ${className || ''} ${sortKey ? 'cursor-pointer hover:bg-theme-surface-alt/80 transition-colors group' : ''}`}
    >
      <div className="flex items-center gap-1">
        <span className={`leading-tight ${isSorted ? 'text-brand-orange font-bold' : ''}`}>{title}</span>
        {sortKey && (
          <span className="shrink-0">
            {direction === 'asc' ? (
              <ArrowUp className="w-3.5 h-3.5 text-brand-orange" />
            ) : direction === 'desc' ? (
              <ArrowDown className="w-3.5 h-3.5 text-brand-orange" />
            ) : (
              <ArrowUpDown className="w-3.5 h-3.5 text-theme-disabled group-hover:text-brand-orange transition-colors" />
            )}
          </span>
        )}
      </div>
    </th>
  );
};

const ManageStatutesTable = ({
  statutes: propStatutes,
  setStatutes: propSetStatutes,
  currentPage: propCurrentPage,
  setCurrentPage: propSetCurrentPage,
  totalItems: propTotalItems,
  totalPages: propTotalPages,
  serverPaginated = false,
  highlightedId,
  toastMessage: propToastMessage,
  setToastMessage: propSetToastMessage,
  isLoading = false,
  onRefresh = null
}) => {
  const navigate = useNavigate();
  const [internalStatutes, setInternalStatutes] = useState([]);
  const [internalCurrentPage, setInternalCurrentPage] = useState(1);
  const [internalToastMessage, setInternalToastMessage] = useState('');
  const [internalLoading, setInternalLoading] = useState(false);

  useEffect(() => {
    if (!propStatutes) {
      setInternalLoading(true);
      statuteService.getStatutes()
        .then(data => setInternalStatutes(data))
        .finally(() => setInternalLoading(false));
    }
  }, [propStatutes]);

  const statutes = propStatutes || internalStatutes;
  const setStatutes = propSetStatutes || setInternalStatutes;
  const loading = isLoading || internalLoading;
  const currentPage = propCurrentPage !== undefined ? propCurrentPage : internalCurrentPage;
  const setCurrentPage = propSetCurrentPage || setInternalCurrentPage;
  const toastMessage = propToastMessage !== undefined ? propToastMessage : internalToastMessage;
  const setToastMessage = propSetToastMessage || setInternalToastMessage;

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalLaw, setModalLaw] = useState('');
  const [modalDate, setModalDate] = useState(null);
  const [modalError, setModalError] = useState('');
  const [availableLaws, setAvailableLaws] = useState([]);
  const [isUpdatingDate, setIsUpdatingDate] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [exportLaw, setExportLaw] = useState('');
  const [exportError, setExportError] = useState('');
  const [isExportingLaw, setIsExportingLaw] = useState(false);
  const [viewModalItem, setViewModalItem] = useState(null);
  const [deleteModalItem, setDeleteModalItem] = useState(null);
  const [deleteConfirmationInput, setDeleteConfirmationInput] = useState('');
  const [deleteError, setDeleteError] = useState('');

  // Collect all unique attachments from viewModalItem (record-level & block-level)
  const modalAttachments = useMemo(() => {
    if (!viewModalItem) return [];
    const list = [];
    const add = (att) => {
      if (!att) return;
      if (Array.isArray(att)) {
        att.forEach(add);
        return;
      }
      const url = typeof att === 'string' ? att : att.url;
      const name = typeof att === 'string' ? getAttachmentDisplayName(att) : (att.name || att.originalName || getAttachmentDisplayName(url));
      if (url && !list.some(x => x.url === url)) {
        list.push({ url, name, raw: att });
      }
    };
    add(viewModalItem.attachments);
    add(viewModalItem.attachment);
    if (Array.isArray(viewModalItem.blocks)) {
      viewModalItem.blocks.forEach(b => {
        add(b.attachments);
        add(b.attachment);
      });
    }
    return list;
  }, [viewModalItem]);

  // Load distinct laws for the update date modal
  useEffect(() => {
    statuteService.getDistinctLaws()
      .then(laws => {
        if (Array.isArray(laws) && laws.length > 0) {
          setAvailableLaws(sortLawsWithPriority(laws));
        }
      })
      .catch(err => console.warn('Could not load distinct laws:', err));
  }, []);
  const [sortConfig, setSortConfig] = useState({ key: 'id', direction: 'desc' });
  const isServerPaginated = Boolean(serverPaginated || propTotalItems !== undefined);
  const itemsPerPage = isServerPaginated ? 100 : 100;

  const handleSort = (key) => {
    setSortConfig(prev => {
      if (prev.key === key) {
        if (prev.direction === 'asc') return { key, direction: 'desc' };
        if (prev.direction === 'desc') return { key: null, direction: null };
        return { key, direction: 'asc' };
      }
      return { key, direction: 'asc' };
    });
  };

  const sortedStatutes = useMemo(() => {
    if (!sortConfig.key || !sortConfig.direction) {
      // Default: Serial Number (ID) descending (latest on top)
      return [...statutes].sort((a, b) => {
        const srA = Number(a.srNumber || a.id || 0);
        const srB = Number(b.srNumber || b.id || 0);
        return srB - srA;
      });
    }

    const { key, direction } = sortConfig;
    const isAsc = direction === 'asc';

    return [...statutes].sort((a, b) => {
      let valA = a[key];
      let valB = b[key];

      if (key === 'id') {
        valA = a.id !== undefined ? a.id : a.srNumber;
        valB = b.id !== undefined ? b.id : b.srNumber;
      }

      if (valA === null || valA === undefined || valA === '') return 1;
      if (valB === null || valB === undefined || valB === '') return -1;

      if (key === 'section') {
        const cmp = compareSections(valA, valB);
        return isAsc ? cmp : -cmp;
      }

      if (Array.isArray(valA)) valA = valA.join(', ');
      if (Array.isArray(valB)) valB = valB.join(', ');

      if (key.toLowerCase().includes('date') || key === 'dated') {
        const dateA = new Date(valA).getTime();
        const dateB = new Date(valB).getTime();
        if (!isNaN(dateA) && !isNaN(dateB)) {
          return isAsc ? dateA - dateB : dateB - dateA;
        }
      }

      const numA = typeof valA === 'number' ? valA : (!isNaN(Number(valA)) && String(valA).trim() !== '' ? Number(valA) : null);
      const numB = typeof valB === 'number' ? valB : (!isNaN(Number(valB)) && String(valB).trim() !== '' ? Number(valB) : null);

      if (numA !== null && numB !== null) {
        return isAsc ? numA - numB : numB - numA;
      }

      const strA = String(valA);
      const strB = String(valB);
      const result = strA.localeCompare(strB, undefined, { numeric: true, sensitivity: 'base' });
      return isAsc ? result : -result;
    });
  }, [statutes, sortConfig]);

  const totalItems = isServerPaginated ? (propTotalItems !== undefined ? propTotalItems : statutes.length) : sortedStatutes.length;
  const totalPages = isServerPaginated ? (propTotalPages !== undefined ? propTotalPages : Math.max(1, Math.ceil(totalItems / itemsPerPage))) : Math.max(1, Math.ceil(totalItems / itemsPerPage));

  const currentData = isServerPaginated ? sortedStatutes : sortedStatutes.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage
  );

  const startIdx = totalItems > 0 ? (currentPage - 1) * itemsPerPage + 1 : 0;
  const endIdx = Math.min(currentPage * itemsPerPage, totalItems);

  // Smooth scroll to highlighted statute row
  useEffect(() => {
    if (highlightedId) {
      const timer = setTimeout(() => {
        const rowEl = document.getElementById(`statute-row-${highlightedId}`);
        if (rowEl) {
          rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [highlightedId]);

  const handleUpdateDate = async () => {
    setModalError('');
    if (!modalLaw || !modalLaw.trim() || !modalDate) {
      setModalError('Please enter/select a Law and choose a Date.');
      return;
    }

    try {
      setIsUpdatingDate(true);
      const formattedDate = `${modalDate.getFullYear()}-${String(modalDate.getMonth() + 1).padStart(2, '0')}-${String(modalDate.getDate()).padStart(2, '0')}`;
      const displayDate = `${String(modalDate.getMonth() + 1).padStart(2, '0')}/${String(modalDate.getDate()).padStart(2, '0')}/${modalDate.getFullYear()}`;
      
      const res = await statuteService.updateLawDate(modalLaw.trim(), formattedDate);
      
      // Update local statutes matching this law
      setStatutes(prev => prev.map(s => {
        if (s.law && s.law.trim().toLowerCase() === modalLaw.trim().toLowerCase()) {
          return { ...s, dated: displayDate };
        }
        return s;
      }));

      setToastMessage(res.message || `Date updated for law "${modalLaw}" successfully.`);
      setTimeout(() => setToastMessage(''), 4000);
      closeModal();
    } catch (err) {
      setModalError(err.response?.data?.message || err.message || 'Failed to update date for law.');
    } finally {
      setIsUpdatingDate(false);
    }
  };

  const closeModal = () => {
    setIsModalOpen(false);
    setModalLaw('');
    setModalDate(null);
    setModalError('');
    setIsUpdatingDate(false);
  };

  const closeExportModal = () => {
    setIsExportModalOpen(false);
    setExportLaw('');
    setExportError('');
    setIsExportingLaw(false);
  };

  const escapeHtml = (str) => String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  const formatBlockDetailForWord = (detail) => {
    if (!detail) return '';
    const str = String(detail).trim();
    if (/<[a-z][\s\S]*>/i.test(str)) return str;
    return escapeHtml(str).replace(/\r?\n/g, '<br/>');
  };

  const formatBlockDate = (dVal) => {
    if (!dVal) return '';
    const d = new Date(dVal);
    if (isNaN(d.getTime())) return String(dVal);
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
  };

  const handleExportLawWord = async () => {
    setExportError('');
    const selectedLaw = exportLaw.trim();
    if (!selectedLaw) {
      setExportError('Please select a Law to export.');
      return;
    }

    try {
      setIsExportingLaw(true);
      const res = await statuteService.exportLawStatutes(selectedLaw);
      const records = Array.isArray(res?.data) ? res.data : [];
      if (records.length === 0) {
        setExportError(`No sections found for "${selectedLaw}".`);
        return;
      }

      const lawTitle = res.law || selectedLaw;
      const sectionsHtml = records.map((rec, idx) => {
        const blocks = Array.isArray(rec.blocks) ? rec.blocks : [];
        const blocksHtml = blocks.map((b) => {
          const bHeading = b.sectionHeading ? `<p style="margin:4px 0 6px 0;font-weight:bold;color:#1f2937;">${escapeHtml(b.sectionHeading)}</p>` : '';
          const dateParts = [
            b.fromDate ? `From: ${escapeHtml(formatBlockDate(b.fromDate))}` : '',
            b.toDate ? `To: ${escapeHtml(formatBlockDate(b.toDate))}` : ''
          ].filter(Boolean);
          const bDate = dateParts.length > 0 ? `<p style="margin:0 0 6px 0;font-size:10pt;color:#6b7280;">${dateParts.join(' | ')}</p>` : '';
          const bDetail = b.detail ? `<div style="margin:4px 0 10px 0;line-height:1.55;">${formatBlockDetailForWord(b.detail)}</div>` : '';
          return `${bHeading}${bDate}${bDetail}`;
        }).join('<hr style="border:none;border-top:1px dashed #e5e7eb;margin:8px 0;"/>');

        const metaParts = [
          rec.chapter ? `Chapter: ${escapeHtml(rec.chapter)}` : '',
          rec.dated ? `Dated: ${escapeHtml(rec.dated)}` : '',
          rec.department ? `Department: ${escapeHtml(rec.department)}` : ''
        ].filter(Boolean);

        return `
          <div style="margin-bottom:20px;padding-bottom:14px;border-bottom:1px solid #d1d5db;">
            <h2 style="margin:0 0 4px 0;font-size:13pt;color:#111827;">
              ${idx + 1}. ${rec.section ? `Section ${escapeHtml(rec.section)}` : `SR #${escapeHtml(rec.id)}`}
              ${rec.heading ? ` — ${escapeHtml(rec.heading)}` : ''}
            </h2>
            ${metaParts.length > 0 ? `<p style="margin:0 0 8px 0;font-size:9.5pt;color:#4b5563;">${metaParts.join(' &nbsp;|&nbsp; ')}</p>` : ''}
            ${blocksHtml || '<p style="color:#6b7280;font-style:italic;">No provision details recorded.</p>'}
          </div>
        `;
      }).join('');

      const wordHtml = `
        <html xmlns:o="urn:schemas-microsoft-com:office:office"
              xmlns:w="urn:schemas-microsoft-com:office:word"
              xmlns="http://www.w3.org/TR/REC-html40">
        <head>
          <meta charset="utf-8" />
          <title>${escapeHtml(lawTitle)}</title>
          <style>
            @page { margin: 0.75in; }
            body { font-family: 'Calibri', 'Times New Roman', serif; font-size: 11pt; color: #111827; line-height: 1.5; }
            table { border-collapse: collapse; width: 100%; margin: 8px 0; }
            th, td { border: 1px solid #9ca3af; padding: 5px 8px; text-align: left; }
          </style>
        </head>
        <body>
          <div style="text-align:center;margin-bottom:22px;padding-bottom:12px;border-bottom:2px solid #111827;">
            <h1 style="margin:0 0 6px 0;font-size:16pt;color:#111827;">${escapeHtml(lawTitle)}</h1>
            <p style="margin:0;font-size:10pt;color:#4b5563;">Complete Sections (Ascending Order) — Total Sections: ${records.length}</p>
          </div>
          ${sectionsHtml}
        </body>
        </html>
      `;

      const safeFileName = lawTitle.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'Statute_Law';
      const blob = new Blob(['\ufeff', wordHtml], { type: 'application/msword;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${safeFileName}_Sections.doc`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      setToastMessage(`Exported ${records.length} section(s) for "${lawTitle}" in ascending order.`);
      setTimeout(() => setToastMessage(''), 4000);
      closeExportModal();
    } catch (err) {
      setExportError(err.response?.data?.message || err.message || 'Failed to export Word document.');
    } finally {
      setIsExportingLaw(false);
    }
  };

  const handleEdit = (row) => {
    const editId = row.mongoId || row._id || row.id || row.srNumber;
    window.open(`/manage-statutes/add?editId=${editId}`, '_blank');
  };

  const handleDeleteConfirm = async () => {
    if (!deleteModalItem) return;

    try {
      await statuteService.deleteStatute(deleteModalItem.id);
      const displayId = deleteModalItem.statuteId || deleteModalItem.statute_id || (deleteModalItem.srNumber ? 'SR #' + deleteModalItem.srNumber : 'Statute #' + deleteModalItem.id);
      setToastMessage('Statute ' + displayId + ' deleted successfully.');
      if (onRefresh) {
        onRefresh();
      } else {
        setStatutes(prev => prev.filter(s => s.id !== deleteModalItem.id));
      }
    } catch (err) {
      setToastMessage('Failed to delete record: ' + err.message);
    }

    setDeleteModalItem(null);
    setDeleteConfirmationInput('');
    setDeleteError('');
    setTimeout(() => setToastMessage(''), 3500);
  };

  return (
    <div className="flex flex-col gap-3 relative animate-fade-in">
      
      {/* Toast Feedback */}
      {toastMessage && (
        <div className="p-3 bg-green-50 dark:bg-green-950/40 border border-green-200 dark:border-green-800 text-green-700 dark:text-green-400 rounded-xl flex items-center justify-between text-sm animate-fade-in">
          <div className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-4 h-4" />
            {toastMessage}
          </div>
          <button onClick={() => setToastMessage('')} className="text-theme-muted hover:text-theme-main">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Table Header Controls */}
      <div className="flex items-center justify-between w-full px-2">
        <div className="flex items-center gap-2.5 flex-wrap">
          <Button 
            variant="outline"
            size="sm"
            onClick={() => setIsModalOpen(true)}
            className="bg-theme-surface hover:bg-theme-surface-alt text-blue-600 border border-blue-200 h-[38px] px-4 shadow-sm"
          >
            <CalendarClock className="w-4 h-4 mr-2" /> Update Dates
          </Button>
          <Button 
            variant="outline"
            size="sm"
            onClick={() => setIsExportModalOpen(true)}
            className="bg-theme-surface hover:bg-theme-surface-alt text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800 h-[38px] px-4 shadow-sm"
          >
            <FileDown className="w-4 h-4 mr-2" /> Export Word
          </Button>
        </div>
        <div className="text-brand-orange font-semibold text-sm">
          Total Records: ({totalItems})
        </div>
      </div>

      {/* Table Container */}
      <div className="bg-theme-surface rounded-xl shadow-sm border border-theme-border overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="text-xs text-theme-main bg-theme-table-header border-b border-theme-border">
              <tr>
                <TableHeader title="ID" sortKey="id" sortConfig={sortConfig} onSort={handleSort} />
                <TableHeader title="Law" sortKey="law" sortConfig={sortConfig} onSort={handleSort} className="min-w-[200px]" />
                <TableHeader title="Chapter" sortKey="chapter" sortConfig={sortConfig} onSort={handleSort} />
                <TableHeader title="Dated" sortKey="dated" sortConfig={sortConfig} onSort={handleSort} />
                <TableHeader title="Section" sortKey="section" sortConfig={sortConfig} onSort={handleSort} />
                <TableHeader title="Section Heading" sortKey="sectionHeading" sortConfig={sortConfig} onSort={handleSort} className="min-w-[250px]" />
                <TableHeader title="Department" sortKey="department" sortConfig={sortConfig} onSort={handleSort} />
                <TableHeader title="Heading" sortKey="heading" sortConfig={sortConfig} onSort={handleSort} className="min-w-[250px]" />
                <th className="px-4 py-4 font-semibold text-theme-main text-center">Attachment</th>
                <th className="px-6 py-4 font-semibold text-theme-main text-center sticky right-0 bg-theme-table-header z-10 shadow-[-4px_0_6px_-2px_rgba(0,0,0,0.06)]">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-theme-border/50">
              {loading ? (
                <tr>
                  <td colSpan={11} className="py-12 text-center">
                    <SquareLoader text="Loading Statutes..." />
                  </td>
                </tr>
              ) : currentData.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-12 text-center text-sm text-theme-muted">
                    No Statutes found.
                  </td>
                </tr>
              ) : (
                currentData.map((row) => {
                  const isHighlighted = highlightedId === row.id;
                  const hasAtt = (Array.isArray(row.attachments) && row.attachments.length > 0) ||
                                 Boolean(row.attachment) ||
                                 Boolean(row.attachmentName) ||
                                 (Array.isArray(row.blocks) && row.blocks.some(b => Array.isArray(b?.attachments) ? b.attachments.length > 0 : Boolean(b?.attachment)));

                  return (
                    <tr 
                      key={row.id} 
                      id={`statute-row-${row.id}`}
                      className={`transition-all duration-300 ${
                        isHighlighted
                          ? 'bg-brand-orange/20 dark:bg-brand-orange/30 ring-2 ring-brand-orange font-medium animate-pulse shadow-sm'
                          : 'hover:bg-theme-surface-alt/50 bg-theme-surface'
                      }`}
                    >
                    <td className="px-6 py-4 text-theme-muted">{row.id}</td>
                    <td className="px-6 py-4 font-medium text-theme-main">
                      <div className="flex flex-col gap-0.5">
                        <span>{row.law}</span>
                        {row.law && (
                          <a
                            href={`/setting/laws?search=${encodeURIComponent(row.law)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-blue-600 hover:text-blue-700 hover:underline cursor-pointer w-fit"
                            title={`Edit ${row.law} master record in Law Settings`}
                          >
                            <Pencil className="w-2.5 h-2.5" /> Edit Law Master
                          </a>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4 text-theme-muted">{row.chapter}</td>
                    <td className="px-6 py-4">
                      <input 
                        type="text" 
                        value={row.dated}
                        readOnly
                        className="border border-theme-border rounded-md px-3 py-1.5 w-28 text-sm bg-theme-surface-alt text-theme-muted cursor-default focus:outline-none"
                      />
                    </td>
                    <td className="px-6 py-4 text-theme-muted">{row.section}</td>
                    <td className="px-6 py-4 text-theme-muted text-xs">{row.sectionHeading}</td>
                    <td className="px-6 py-4 text-theme-muted">{row.department}</td>
                    <td className="px-6 py-4 text-theme-muted text-xs">{row.heading}</td>
                    <td className="px-4 py-4 text-center">
                      {hasAtt ? (
                        <button
                          type="button"
                          onClick={() => setViewModalItem(row)}
                          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-xs font-semibold bg-[#7c4dff]/20 hover:bg-[#7c4dff]/30 text-[#651fff] dark:text-[#b388ff] border border-[#7c4dff]/40 shadow-sm transition-all cursor-pointer"
                          title="View Attachment"
                        >
                          <Eye className="w-3 h-3 shrink-0" />
                          <span>view</span>
                        </button>
                      ) : (
                        <span className="text-theme-muted/50">—</span>
                      )}
                    </td>
                    <td className="px-6 py-4 sticky right-0 bg-theme-surface z-10 shadow-[-4px_0_6px_-2px_rgba(0,0,0,0.06)]">
                      <div className="flex items-center justify-center gap-1.5">
                        <a 
                          href={`/statutes/view/${row.srNumber || row.id || row.mongoId}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="p-1.5 text-theme-muted hover:text-brand-orange border border-theme-border rounded-lg hover:bg-orange-50 dark:hover:bg-brand-orange/10 transition-colors inline-flex items-center justify-center cursor-pointer shadow-2xs" 
                          title="View Statute in new tab"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </a>
                        <button 
                          onClick={() => handleEdit(row)}
                          className="p-1.5 text-theme-muted hover:text-blue-500 border border-theme-border rounded-lg hover:bg-blue-50 dark:hover:bg-blue-500/10 transition-colors" 
                          title="Edit"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button 
                          onClick={() => setDeleteModalItem(row)}
                          className="p-1.5 text-theme-muted hover:text-red-500 border border-theme-border rounded-lg hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors" 
                          title="Delete"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              }))}
            </tbody>
        </table>
        </div>

        {/* Pagination Footer */}
        <Pagination
          currentPage={currentPage}
          totalPages={totalPages}
          totalItems={totalItems}
          itemsPerPage={itemsPerPage}
          onPageChange={(page) => setCurrentPage(page)}
        />
      </div>

      {/* View Statute Modal */}
      <Modal
        isOpen={Boolean(viewModalItem)}
        onClose={() => setViewModalItem(null)}
        title="Statute Details"
        subtitle={`SR #${viewModalItem?.id} • Dated ${viewModalItem?.dated}`}
        icon={FileText}
        footer={
          <>
            <Button 
              variant="outline" 
              size="sm"
              onClick={() => setViewModalItem(null)}
            >
              Close
            </Button>
            <Button 
              variant="primary" 
              size="sm"
              className="bg-brand-orange hover:bg-[#D44E35] text-white"
              onClick={() => {
                const toEdit = viewModalItem;
                setViewModalItem(null);
                handleEdit(toEdit);
              }}
            >
              <Pencil className="w-3.5 h-3.5 mr-1.5" /> Edit Record
            </Button>
          </>
        }
      >
        {viewModalItem && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="p-3.5 rounded-xl border border-theme-border bg-theme-surface-alt/20">
                <span className="block text-xs text-theme-muted mb-1 font-medium">Department</span>
                <span className="font-semibold text-theme-main">{viewModalItem.department}</span>
              </div>
              <div className="p-3.5 rounded-xl border border-theme-border bg-theme-surface-alt/20">
                <span className="block text-xs text-theme-muted mb-1 font-medium">Chapter</span>
                <span className="font-semibold text-theme-main">{viewModalItem.chapter}</span>
              </div>
            </div>

            <div className="p-3.5 rounded-xl border border-theme-border bg-theme-surface-alt/20">
              <span className="block text-xs text-theme-muted mb-1 font-medium">Law / Statute</span>
              <p className="text-theme-main font-semibold leading-relaxed">{viewModalItem.law}</p>
            </div>

            <div className="p-3.5 rounded-xl border border-theme-border bg-theme-surface-alt/20">
              <span className="block text-xs text-theme-muted mb-1 font-medium">Section & Section Heading</span>
              <p className="text-theme-main font-medium">
                <strong className="text-brand-orange">Section {viewModalItem.section}:</strong> {viewModalItem.sectionHeading}
              </p>
            </div>

            <div className="p-3.5 rounded-xl border border-theme-border bg-theme-surface-alt/20">
              <span className="block text-xs text-theme-muted mb-1 font-medium">Main Heading</span>
              <p className="text-theme-main leading-relaxed">{viewModalItem.heading}</p>
            </div>

            {/* Attachments Section with Download / View Actions */}
            <div className="p-3.5 rounded-xl border border-theme-border bg-theme-surface-alt/20">
              <span className="block text-xs text-theme-muted mb-2 font-medium">
                Attachments ({modalAttachments.length})
              </span>
              {modalAttachments.length > 0 ? (
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {modalAttachments.map((att, idx) => (
                    <div key={idx} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-theme-surface border border-theme-border">
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText className="w-4 h-4 text-brand-orange shrink-0" />
                        <span className="text-xs font-medium text-theme-main truncate" title={att.name}>{att.name}</span>
                      </div>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => downloadOrViewAttachment(att.raw || att.url)}
                        className="shrink-0 text-brand-orange hover:text-white hover:bg-brand-orange border-brand-orange/40 text-xs py-1 px-2.5"
                      >
                        <ExternalLink className="w-3 h-3 mr-1" /> View / Download
                      </Button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-theme-muted">No attachments attached to this statute record.</p>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={Boolean(deleteModalItem)}
        onClose={() => {
          setDeleteModalItem(null);
          setDeleteConfirmationInput('');
          setDeleteError('');
        }}
        maxWidth="max-w-md"
      >
        {deleteModalItem && (
          <div>
            <div className="flex items-center gap-3.5 mb-4">
              <div className="w-11 h-11 rounded-full bg-red-500/10 text-red-500 flex items-center justify-center shrink-0 border border-red-500/20">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-bold text-theme-main">Delete Statute Record</h3>
                <p className="text-xs text-theme-muted">This action is permanent and cannot be undone.</p>
              </div>
            </div>

            {deleteError && (
              <div className="mb-4 p-2.5 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 text-red-600 dark:text-red-400 rounded-xl text-xs flex items-center gap-2 animate-fade-in">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{deleteError}</span>
              </div>
            )}

            <div className="mb-5 space-y-2 text-sm text-theme-muted">
              <p>Are you sure you want to permanently delete this record?</p>
              <div className="p-3 bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900 rounded-xl text-theme-main font-medium text-xs space-y-1">
                <div><span className="text-theme-muted">Record:</span> <span className="font-bold text-brand-orange">{deleteModalItem.statuteId || ('SR #' + (deleteModalItem.srNumber || deleteModalItem.id))}</span></div>
                {deleteModalItem.law && <div><span className="text-theme-muted">Law:</span> {deleteModalItem.law}</div>}
                {deleteModalItem.section && <div><span className="text-theme-muted">Section:</span> {deleteModalItem.section}</div>}
              </div>
              <p className="text-xs text-theme-muted">Subsequent SR numbers will automatically adjust down so no SR# is missing.</p>
            </div>

            <div className="flex items-center justify-end gap-3 pt-1">
              <Button 
                variant="outline" 
                size="sm"
                onClick={() => {
                  setDeleteModalItem(null);
                  setDeleteConfirmationInput('');
                  setDeleteError('');
                }}
              >
                Cancel
              </Button>
              <Button 
                variant="primary" 
                size="sm"
                className="bg-red-600 hover:bg-red-700 text-white shadow-xs"
                onClick={handleDeleteConfirm}
              >
                <Trash2 className="w-3.5 h-3.5 mr-1.5" /> Delete Record
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Update Dates Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={closeModal}
        title="Update Law Date"
        icon={CalendarClock}
        maxWidth="max-w-md"
        footer={
          <>
            <Button variant="outline" size="sm" onClick={closeModal} className="px-4" disabled={isUpdatingDate}>
              Cancel
            </Button>
            <Button 
              variant="primary" 
              size="sm" 
              onClick={handleUpdateDate} 
              disabled={isUpdatingDate}
              className="px-6 bg-brand-orange hover:bg-brand-orange-hover text-white shadow-sm"
            >
              {isUpdatingDate ? 'Updating...' : 'Update Date'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {modalError && (
            <div className="p-3 text-sm text-red-600 bg-red-50 dark:bg-red-950/40 border border-red-100 dark:border-red-900 rounded-lg">
              {modalError}
            </div>
          )}
          
          <div className="space-y-1.5 relative">
            <label className="text-sm font-medium text-theme-main">Select or Enter Law</label>
            <input 
              type="text"
              list="statute-law-suggestions"
              placeholder="e.g. Income Tax Ordinance, 2001"
              value={modalLaw}
              onChange={(e) => setModalLaw(e.target.value)}
              className="w-full px-3 py-2 border border-theme-border rounded-lg text-sm focus:outline-none focus:border-brand-orange focus:ring-1 focus:ring-brand-orange transition-colors bg-theme-surface text-theme-main"
            />
            <datalist id="statute-law-suggestions">
              {availableLaws.map((lawName, idx) => (
                <option key={idx} value={lawName} />
              ))}
            </datalist>
            <p className="text-[11px] text-theme-muted">Updates latest from-date for this law across all sections without affecting other data.</p>
          </div>

          <div className="space-y-1.5 relative">
            <label className="text-sm font-medium text-theme-main">New Date</label>
            <DatePicker 
              selectedDate={modalDate}
              onChange={setModalDate}
              placeholder="Select new date"
              className="w-full"
            />
          </div>
        </div>
      </Modal>

      {/* Export Law to Word Modal */}
      <Modal
        isOpen={isExportModalOpen}
        onClose={closeExportModal}
        title="Export Law Sections (Word)"
        icon={FileDown}
        maxWidth="max-w-md"
        footer={
          <>
            <Button variant="outline" size="sm" onClick={closeExportModal} className="px-4" disabled={isExportingLaw}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleExportLawWord}
              disabled={isExportingLaw || !exportLaw}
              className="px-6 bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm"
            >
              {isExportingLaw ? 'Exporting...' : 'Export Word (.doc)'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {exportError && (
            <div className="p-3 text-sm text-red-600 bg-red-50 dark:bg-red-950/40 border border-red-100 dark:border-red-900 rounded-lg">
              {exportError}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-sm font-medium text-theme-main">Select Law *</label>
            <select
              value={exportLaw}
              onChange={(e) => {
                setExportLaw(e.target.value);
                setExportError('');
              }}
              className="w-full px-3 py-2 border border-theme-border rounded-lg text-sm focus:outline-none focus:border-brand-orange focus:ring-1 focus:ring-brand-orange transition-colors bg-theme-surface text-theme-main"
            >
              <option value="">-- Select Law --</option>
              {availableLaws.map((lawName, idx) => (
                <option key={idx} value={lawName}>{lawName}</option>
              ))}
            </select>
            <p className="text-[11px] text-theme-muted">
              All sections related to the selected Law will be exported in ascending order as a Word document.
            </p>
          </div>
        </div>
      </Modal>

    </div>
  );
};

export default ManageStatutesTable;


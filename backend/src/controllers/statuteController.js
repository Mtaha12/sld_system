import Statute from '../models/Statute.js';
import UserActivity from '../models/UserActivity.js';
import { spoofStatute } from '../utils/spammerHoneypot.js';
import logger from '../utils/logger.js';
import mongoose from 'mongoose';
import { sanitizeBlocksAttachments as sanitizeBlocksAttachmentsStorage, sanitizeAttachments } from '../utils/attachmentStorage.js';
import { adjustSrOnDelete } from '../utils/resequenceSr.js';
import { getBoardStatuteAndNotificationCounts, invalidateBoardCountsCache } from '../utils/dashboardBoardStats.js';
import { sortLawNamesWithPriority } from '../utils/priorityOrdering.js';
import { enforceDailyDownloadQuota } from '../utils/downloadQuotaGuard.js';
import { getCaseLawNamesSet } from './caseController.js';
import { deduplicateLawItems, normalizeLawKey } from '../utils/lawDeduplicator.js';

/**
 * Ensures sanitizeBlocksAttachments is safely defined in all execution environments
 */
const sanitizeBlocksAttachments = (blocks) => {
  if (typeof sanitizeBlocksAttachmentsStorage === 'function') {
    return sanitizeBlocksAttachmentsStorage(blocks);
  }
  if (!Array.isArray(blocks)) return [];
  return blocks.map((b) => {
    if (!b || typeof b !== 'object') return b;
    const blockCopy = { ...b };
    if (Array.isArray(blockCopy.attachments)) {
      blockCopy.attachments = typeof sanitizeAttachments === 'function' ? sanitizeAttachments(blockCopy.attachments) : blockCopy.attachments;
    }
    if (blockCopy.attachment) {
      const sanitized = typeof sanitizeAttachments === 'function' ? sanitizeAttachments([blockCopy.attachment]) : [blockCopy.attachment];
      blockCopy.attachment = sanitized.length > 0 ? sanitized[0] : null;
    }
    return blockCopy;
  });
};

/**
 * Format statute for frontend representation
 */
const formatStatuteForFrontend = (s) => {
  // Derive dated and sectionHeading from first block if present
  let dated = '';
  let sectionHeading = '';

  if (s.blocks && s.blocks.length > 0) {
    if (s.blocks[0].fromDate) {
      // Format Date object or string
      const d = new Date(s.blocks[0].fromDate);
      if (!isNaN(d.getTime())) {
        dated = `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
      } else {
        dated = s.blocks[0].fromDate;
      }
    }
    sectionHeading = s.blocks[0].sectionHeading || '';
  }

  return {
    id: s.srNumber || s.statuteId || s._id.toString(), // Frontend looks up by id, which maps to srNumber or statuteId
    mongoId: s._id.toString(),
    statuteId: s.statuteId || s.statute_id || '',
    statute_id: s.statute_id || s.statuteId || '',
    srNumber: s.srNumber || s.statuteId || '',
    law: s.law || '',
    chapter: s.chapter || '',

    status: s.status || 'active',
    dated,
    section: s.section || '',
    sectionHeading,
    department: s.department ? s.department.charAt(0).toUpperCase() + s.department.slice(1) : 'Tax',
    heading: s.heading || '',
    blocks: s.blocks || []
  };
};

const escapeRegex = (str) => {
  if (!str) return '';
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

let cachedDistinctLaws = null;
let cachedRawDistinctLaws = null;
let cachedDistinctLawsExpiresAt = 0;

const STATUTE_SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const STATUTE_SEARCH_CACHE_MAX = 250;
const statuteSearchCache = new Map();
let cachedTotalStatutesCount = 0;
let cachedTotalStatutesExpiresAt = 0;

const statuteMetaCache = new Map();
const STATUTE_META_CACHE_MAX = 500;
const STATUTE_META_CACHE_TTL_MS = 30 * 60 * 1000;

const getCachedRawDistinctLawList = async () => {
  const now = Date.now();
  if (cachedRawDistinctLaws && now < cachedDistinctLawsExpiresAt) {
    return cachedRawDistinctLaws;
  }
  const laws = await Statute.distinct('law', { isDeleted: { $ne: true } });
  const cleanLaws = sortLawNamesWithPriority(
    Array.from(new Set(laws.filter(Boolean).map(l => String(l).trim()).filter(Boolean)))
  );

  cachedRawDistinctLaws = cleanLaws;
  cachedDistinctLawsExpiresAt = now + 10 * 60 * 1000;
  return cleanLaws;
};

const getCachedDistinctLawList = async () => {
  const now = Date.now();
  if (cachedDistinctLaws && now < cachedDistinctLawsExpiresAt) {
    return cachedDistinctLaws;
  }
  const [rawLaws, caseLawSet] = await Promise.all([
    getCachedRawDistinctLawList(),
    getCaseLawNamesSet().catch(() => new Set())
  ]);
  const deduped = deduplicateLawItems(rawLaws, caseLawSet);
  cachedDistinctLaws = deduped;
  cachedDistinctLawsExpiresAt = now + 10 * 60 * 1000;
  return deduped;
};

const invalidateStatuteCaches = () => {
  cachedDistinctLaws = null;
  cachedRawDistinctLaws = null;
  cachedDistinctLawsExpiresAt = 0;
  cachedTotalStatutesCount = 0;
  cachedTotalStatutesExpiresAt = 0;
  statuteSearchCache.clear();
  statuteMetaCache.clear();
  invalidateBoardCountsCache();
};

/**
 * Statute APIs Controllers
 */
export const getStatutes = async (req, res, next) => {
  try {
    const { 
      query, page, limit, all, full, compact, sortField, sortOrder,
      law, section, chapter, text, text2, heading, department, exact
    } = req.query;

    const isSpammer = req.user?.isSpammer === true;
    const cacheKey = isSpammer ? null : JSON.stringify(req.query);
    if (cacheKey) {
      const hit = statuteSearchCache.get(cacheKey);
      if (hit && Date.now() - hit.ts < STATUTE_SEARCH_CACHE_TTL_MS) {
        statuteSearchCache.delete(cacheKey);
        statuteSearchCache.set(cacheKey, hit);
        return res.status(200).json(hit.payload);
      }
    }

    const filter = { isDeleted: { $ne: true } };

    // Explicit law filter — resolve against cached exact law strings for B-tree index lookup
    const targetLaw = (law || '').trim();
    if (targetLaw) {
      const distinctLaws = await getCachedRawDistinctLawList();
      const targetNorm = normalizeLawKey(targetLaw);
      const targetLower = targetLaw.toLowerCase();
      const matched = exact === 'true'
        ? distinctLaws.filter((l) => normalizeLawKey(l) === targetNorm)
        : distinctLaws.filter((l) => l.toLowerCase().includes(targetLower));

      if (matched.length === 1) {
        filter.law = matched[0];
      } else if (matched.length > 1 && matched.length <= 200) {
        filter.law = { $in: matched };
      } else if (exact === 'true') {
        filter.law = new RegExp(`^${escapeRegex(targetLaw)}$`, 'i');
      } else {
        filter.law = new RegExp(escapeRegex(targetLaw), 'i');
      }
    }

    if (section && section.trim()) {
      const rawSec = section.trim();
      const cleanSec = rawSec.replace(/^(?:section|sec\.?)\s*/i, '').trim();
      filter.section = new RegExp(`^(?:section\\s+)?${escapeRegex(cleanSec)}$`, 'i');
    }

    if (chapter && chapter.trim()) {
      filter.chapter = new RegExp(escapeRegex(chapter.trim()), 'i');
    }

    if (department && department.trim()) {
      filter.department = new RegExp(escapeRegex(department.trim()), 'i');
    }

    if (heading && heading.trim()) {
      filter.heading = new RegExp(escapeRegex(heading.trim()), 'i');
    }

    const textQueries = [text, text2].filter(t => t && t.trim()).map(t => t.trim());
    if (textQueries.length > 0) {
      filter.$and = filter.$and || [];
      for (const t of textQueries) {
        const textRegex = new RegExp(escapeRegex(t), 'i');
        // Text search is deliberately limited to the substantive text of blocks.
        // Do not match a record only because the term appears in a heading or
        // another top-level statute field.
        filter.$and.push({
          'blocks.detail': textRegex
        });
      }
    }

    // Generic query fallback
    if (query && query.trim()) {
      const q = query.trim().replace(/\bsaes\b/gi, 'sales');
      const searchRegex = new RegExp(escapeRegex(q), 'i');

      const tokens = q.split(/\s+/).filter(Boolean).map(escapeRegex);
      const tokenRegex = tokens.length > 1 
        ? new RegExp(tokens.map(t => `(?=.*${t})`).join(''), 'i')
        : searchRegex;

      const queryOr = [
        { statuteId: searchRegex },
        { statute_id: searchRegex },
        { srNumber: searchRegex },
        { law: tokenRegex },
        { chapter: searchRegex },
        { section: searchRegex },
        { heading: searchRegex },
        { department: searchRegex }
      ];

      // Only search inside blocks.detail if exact is not specified and no explicit law filter
      if (!targetLaw && exact !== 'true') {
        queryOr.push({ 'blocks.sectionHeading': searchRegex }, { 'blocks.detail': searchRegex });
      }

      if (filter.$or) {
        filter.$and = filter.$and || [];
        filter.$and.push({ $or: filter.$or }, { $or: queryOr });
        delete filter.$or;
      } else {
        filter.$or = queryOr;
      }
    }

    const pageNum = parseInt(page, 10);
    const limitNum = parseInt(limit, 10);
    const isAll = all === 'true';

    const safeLimit = isAll ? 1000 : Math.min(Math.max(limitNum || 100, 1), 1000);
    const safePage = Math.max(pageNum || 1, 1);

    const order = sortOrder === 'desc' ? -1 : 1;
    let sortObj = { srNumberInt: -1 };
    let useCollation = false;

    if (sortField === 'section' || (!sortField && targetLaw)) {
      sortObj = { section: order, srNumberInt: order };
      useCollation = true;
    } else if (sortField === 'law') {
      sortObj = { law: order, srNumberInt: order };
    } else if (sortField === 'chapter') {
      sortObj = { chapter: order, srNumberInt: order };
    } else if (sortField === 'department') {
      sortObj = { department: order, srNumberInt: order };
    } else if (sortField === 'srNumber' || sortField === 'id') {
      sortObj = { srNumberInt: order };
    }

    let dbQuery = Statute.find(filter).sort(sortObj);
    if (useCollation) {
      dbQuery = dbQuery.collation({ locale: 'en', numericOrdering: true });
    }

    if (compact === 'true' && full !== 'true') {
      dbQuery = dbQuery.select('statuteId statute_id srNumber law chapter section heading department status createdAt updatedAt blocks.sectionHeading blocks.fromDate blocks.toDate blocks.attachments blocks.attachment');
    } else if (full !== 'true') {
      dbQuery = dbQuery.select('statuteId statute_id srNumber law chapter section heading department status blocks createdAt updatedAt');
    }

    if (!isAll) {
      dbQuery = dbQuery.skip((safePage - 1) * safeLimit).limit(safeLimit);
    }

    const isUnfiltered = Object.keys(filter).length === 1;
    const nowTs = Date.now();
    const hasWarmUnfilteredCount = isUnfiltered && cachedTotalStatutesCount > 0 && nowTs < cachedTotalStatutesExpiresAt;
    const needCount = !isAll && !hasWarmUnfilteredCount;

    const [statutes, rawTotal] = await Promise.all([
      dbQuery.lean(),
      needCount ? Statute.countDocuments(filter) : Promise.resolve(hasWarmUnfilteredCount ? cachedTotalStatutesCount : null)
    ]);

    if (isUnfiltered && rawTotal !== null) {
      cachedTotalStatutesCount = rawTotal;
      cachedTotalStatutesExpiresAt = nowTs + STATUTE_SEARCH_CACHE_TTL_MS;
    }

    const total = rawTotal !== null ? rawTotal : statutes.length;
    const totalPages = isAll ? 1 : (Math.ceil(total / safeLimit) || 1);

    const data = (isSpammer ? statutes.map(spoofStatute) : statutes).map(formatStatuteForFrontend);
    const boardCounts = await getBoardStatuteAndNotificationCounts({ liveStatutes: isUnfiltered ? total : null });

    const payload = {
      success: true,
      message: 'Statutes retrieved successfully.',
      count: data.length,
      total,
      dashboardTotal: boardCounts.boardStatutes,
      totalPages,
      currentPage: safePage,
      data
    };

    if (cacheKey) {
      if (statuteSearchCache.size >= STATUTE_SEARCH_CACHE_MAX) {
        const oldest = statuteSearchCache.keys().next().value;
        statuteSearchCache.delete(oldest);
      }
      statuteSearchCache.set(cacheKey, { ts: Date.now(), payload });
    }

    return res.status(200).json(payload);
  } catch (error) {
    next(error);
  }
};

export const getStatuteById = async (req, res, next) => {
  try {
    const { id } = req.params;

    // Retrieve by srNumber, statuteId, or Mongo ID
    const parsedSr = Number(id);
    const query = {
      $or: [
        { statuteId: id },
        { statute_id: id },
        { srNumber: String(id) },
        ...(Number.isFinite(parsedSr) ? [{ srNumberInt: parsedSr }, { srNumber: parsedSr }] : []),
        ...(mongoose.isValidObjectId(id) ? [{ _id: id }] : [])
      ],
      isDeleted: { $ne: true }
    };

    const s = await Statute.findOne(query).lean();

    if (!s) {
      return res.status(404).json({
        success: false,
        message: 'Statute record not found.'
      });
    }

    if (req.user) {
      const quotaCheck = await enforceDailyDownloadQuota(req, 'statute', s.statuteId || s.srNumber || s._id);
      if (!quotaCheck.allowed) {
        return res.status(quotaCheck.status || 429).json({ success: false, message: quotaCheck.message });
      }
      const clientIp = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || req.ip || '127.0.0.1').split(',')[0].trim().replace(/^::ffff:/, '');
      UserActivity.create({
        activityType: 'statute',
        userId: req.user._id,
        loginId: req.user.loginId || req.user.username || req.user.email,
        fullName: req.user.fullName || req.user.username,
        agency: req.user.agencyName || 'General',
        documentId: s.statuteId || s.srNumber,
        documentNumber: s.section || s.statuteId || s.srNumber,
        documentTitle: s.heading || s.law || 'Statute Section',
        ipAddress: clientIp,
        dated: new Date(),
      }).catch(() => {});
    }

    const payload = req.user?.isSpammer === true ? spoofStatute(s) : s;

    return res.status(200).json({
      success: true,
      data: formatStatuteForFrontend(payload)
    });
  } catch (error) {
    next(error);
  }
};

const extractStatuteDate = (doc) => {
  if (!doc) return '';
  const firstBlock = Array.isArray(doc.blocks) && doc.blocks.length > 0 ? doc.blocks[0] : null;
  if (firstBlock?.fromDate) {
    const d = new Date(firstBlock.fromDate);
    if (!isNaN(d.getTime())) {
      return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
    }
    return String(firstBlock.fromDate);
  }
  if (firstBlock?.toDate) {
    const d = new Date(firstBlock.toDate);
    if (!isNaN(d.getTime())) {
      return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
    }
    return String(firstBlock.toDate);
  }
  if (doc.createdAt) {
    const d = new Date(doc.createdAt);
    if (!isNaN(d.getTime())) {
      return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
    }
  }
  return '';
};

/**
 * GET /api/statutes/next-sr
 * Returns the highest existing Statute SR # and the next sequential SR #.
 */
export const getNextStatuteSr = async (req, res, next) => {
  try {
    const { law: targetLaw } = req.query;

    const selectMetaFields = 'srNumber srNumberInt law chapter heading department section blocks.sectionHeading blocks.fromDate createdAt updatedAt';
    const [lawStatute, initialTopStatute] = await Promise.all([
      (targetLaw && targetLaw.trim())
        ? Statute.findOne({
            isDeleted: { $ne: true },
            law: new RegExp('^' + escapeRegex(targetLaw.trim()) + '$', 'i')
          })
            .sort({ srNumberInt: -1 })
            .select(selectMetaFields)
            .lean()
        : Promise.resolve(null),
      Statute.findOne({ isDeleted: { $ne: true } })
        .sort({ srNumberInt: -1 })
        .select(selectMetaFields)
        .lean()
    ]);

    let topStatute = initialTopStatute;
    if (!topStatute) {
      topStatute = await Statute.findOne({ isDeleted: { $ne: true } })
        .sort({ _id: -1 })
        .select(selectMetaFields)
        .lean();
    }

    let latestSr = 0;
    if (topStatute) {
      if (typeof topStatute.srNumberInt === 'number' && !isNaN(topStatute.srNumberInt) && topStatute.srNumberInt > 0) {
        latestSr = topStatute.srNumberInt;
      } else if (topStatute.srNumber && !isNaN(parseInt(topStatute.srNumber, 10))) {
        latestSr = parseInt(topStatute.srNumber, 10);
      }
    }

    if (latestSr === 0) {
      const byId = await Statute.findOne({ isDeleted: { $ne: true } })
        .sort({ _id: -1 })
        .select('srNumber srNumberInt')
        .lean();
      if (byId?.srNumberInt && !isNaN(byId.srNumberInt)) {
        latestSr = byId.srNumberInt;
      } else if (byId?.srNumber && !isNaN(parseInt(byId.srNumber, 10))) {
        latestSr = parseInt(byId.srNumber, 10);
      }
    }

    const nextSr = latestSr > 0 ? latestSr + 1 : 1;

    // Retrieve previous entry fields (chapter, law, heading, department)
    let law = (lawStatute?.law || topStatute?.law || targetLaw || '').trim();
    let chapter = (lawStatute?.chapter || topStatute?.chapter || '').trim();
    let heading = (lawStatute?.heading || lawStatute?.blocks?.[0]?.sectionHeading || topStatute?.heading || topStatute?.blocks?.[0]?.sectionHeading || '').trim();
    let department = (lawStatute?.department || topStatute?.department || 'tax').toLowerCase().trim();

    if (!law) {
      const withLaw = await Statute.findOne({
        isDeleted: { $ne: true },
        law: { $exists: true, $nin: ['', null], $regex: /\S/ }
      })
        .sort({ srNumberInt: -1, _id: -1 })
        .select('law')
        .lean();
      if (withLaw?.law && withLaw.law.trim()) law = withLaw.law.trim();
    }

    if (!chapter && targetLaw && targetLaw.trim()) {
      const withLawChapter = await Statute.findOne({
        isDeleted: { $ne: true },
        law: new RegExp('^' + escapeRegex(targetLaw.trim()) + '$', 'i'),
        chapter: { $exists: true, $nin: ['', null], $regex: /\S/ }
      })
        .sort({ srNumberInt: -1, _id: -1 })
        .select('chapter')
        .lean();
      if (withLawChapter?.chapter && withLawChapter.chapter.trim()) {
        chapter = withLawChapter.chapter.trim();
      }
    }

    if (!chapter) {
      const withChapter = await Statute.findOne({
        isDeleted: { $ne: true },
        chapter: { $exists: true, $nin: ['', null], $regex: /\S/ }
      })
        .sort({ srNumberInt: -1, _id: -1 })
        .select('chapter')
        .lean();
      if (withChapter?.chapter && withChapter.chapter.trim()) chapter = withChapter.chapter.trim();
    }

    if (!heading && targetLaw && targetLaw.trim()) {
      const withLawHeading = await Statute.findOne({
        isDeleted: { $ne: true },
        law: new RegExp('^' + escapeRegex(targetLaw.trim()) + '$', 'i'),
        $or: [
          { heading: { $exists: true, $nin: ['', null], $regex: /\S/ } },
          { 'blocks.0.sectionHeading': { $exists: true, $nin: ['', null], $regex: /\S/ } }
        ]
      })
        .sort({ srNumberInt: -1, _id: -1 })
        .select('heading blocks')
        .lean();
      if (withLawHeading?.heading && withLawHeading.heading.trim()) {
        heading = withLawHeading.heading.trim();
      } else if (withLawHeading?.blocks?.[0]?.sectionHeading && withLawHeading.blocks[0].sectionHeading.trim()) {
        heading = withLawHeading.blocks[0].sectionHeading.trim();
      }
    }

    if (!heading) {
      const withHeading = await Statute.findOne({
        isDeleted: { $ne: true },
        $or: [
          { heading: { $exists: true, $nin: ['', null], $regex: /\S/ } },
          { 'blocks.0.sectionHeading': { $exists: true, $nin: ['', null], $regex: /\S/ } }
        ]
      })
        .sort({ srNumberInt: -1, _id: -1 })
        .select('heading blocks')
        .lean();
      if (withHeading?.heading && withHeading.heading.trim()) {
        heading = withHeading.heading.trim();
      } else if (withHeading?.blocks?.[0]?.sectionHeading && withHeading.blocks[0].sectionHeading.trim()) {
        heading = withHeading.blocks[0].sectionHeading.trim();
      }
    }

    if ((!department || department === 'tax') && targetLaw && targetLaw.trim()) {
      const withLawDept = await Statute.findOne({
        isDeleted: { $ne: true },
        law: new RegExp('^' + escapeRegex(targetLaw.trim()) + '$', 'i'),
        department: { $exists: true, $nin: ['', null], $regex: /\S/ }
      })
        .sort({ srNumberInt: -1, _id: -1 })
        .select('department')
        .lean();
      if (withLawDept?.department && withLawDept.department.trim()) {
        department = withLawDept.department.toLowerCase().trim();
      }
    }

    if (!department || department === 'tax') {
      const withDept = await Statute.findOne({
        isDeleted: { $ne: true },
        department: { $exists: true, $nin: ['', null], $regex: /\S/ }
      })
        .sort({ srNumberInt: -1, _id: -1 })
        .select('department')
        .lean();
      if (withDept?.department && withDept.department.trim()) {
        department = withDept.department.toLowerCase().trim();
      }
    }

    const activeDoc = lawStatute || topStatute;
    const lastEntryDate = extractStatuteDate(activeDoc) || extractStatuteDate(topStatute);
    const fromDate = activeDoc?.blocks?.[0]?.fromDate || topStatute?.blocks?.[0]?.fromDate || '';
    const toDate = activeDoc?.blocks?.[0]?.toDate || topStatute?.blocks?.[0]?.toDate || '';

    return res.status(200).json({
      success: true,
      latestSr,
      nextSr,
      lastEntry: {
        law,
        chapter,
        heading,
        department,
        lastEntryDate,
        fromDate,
        toDate
      }
    });
  } catch (error) {
    next(error);
  }
};

export const createStatute = async (req, res, next) => {
  try {
    const { srNumber, department, chapter, law, section, heading, blocks } = req.body;

    let finalSr = srNumber && typeof srNumber === 'string' ? srNumber.trim() : '';

    if (finalSr) {
      const exist = await Statute.findOne({ srNumber: finalSr, isDeleted: { $ne: true } }).select('_id').lean();
      if (exist) {
        return res.status(400).json({
          success: false,
          message: `Statute with SR #${finalSr} already exists.`
        });
      }
    } else {
      // Auto-assign next sequential SR #
      const topStatute = await Statute.findOne({ isDeleted: { $ne: true }, srNumberInt: { $ne: null } })
        .sort({ srNumberInt: -1 })
        .select('srNumber srNumberInt')
        .lean();
      let latestSr = 0;
      if (topStatute) {
        if (typeof topStatute.srNumberInt === 'number' && !isNaN(topStatute.srNumberInt)) {
          latestSr = topStatute.srNumberInt;
        } else if (topStatute.srNumber && !isNaN(parseInt(topStatute.srNumber, 10))) {
          latestSr = parseInt(topStatute.srNumber, 10);
        }
      }
      finalSr = String(latestSr > 0 ? latestSr + 1 : 1);
    }

    const srInt = !isNaN(parseInt(finalSr, 10)) ? parseInt(finalSr, 10) : undefined;

    const newStatute = new Statute({
      srNumber: finalSr,
      srNumberInt: srInt,
      department: department || 'tax',
      chapter: chapter || '',
      law: law || '',
      section: section || '',
      heading: heading || '',
      blocks: sanitizeBlocksAttachments(blocks || [])
    });

    await newStatute.save();

    invalidateStatuteCaches();
    logger.info(`[Statute Created] Statute ID ${newStatute.statuteId} (SR #${newStatute.srNumber}) added.`);

    return res.status(201).json({
      success: true,
      message: 'Statute record created successfully.',
      data: formatStatuteForFrontend(newStatute)
    });
  } catch (error) {
    next(error);
  }
};

export const updateStatute = async (req, res, next) => {
  try {
    const { id } = req.params;

    const query = mongoose.isValidObjectId(id)
      ? { _id: id, isDeleted: { $ne: true } }
      : {
          $or: [
            { statuteId: id },
            { statute_id: id },
            { srNumber: id }
          ],
          isDeleted: { $ne: true }
        };

    const { srNumber, department, chapter, law, section, heading, blocks, display, status } = req.body;

    const s = await Statute.findOne(query);
    if (!s) {
      return res.status(404).json({
        success: false,
        message: 'Statute record not found.'
      });
    }

    // Strictly preserve original srNumber on edit: never reassign to a new counter or generated ID
    const originalSr = s.srNumber;
    if (srNumber && String(srNumber).trim() && String(srNumber).trim() !== String(s.srNumber).trim()) {
      const cleanSr = String(srNumber).trim();
      const exist = await Statute.findOne({ srNumber: cleanSr, _id: { $ne: s._id }, isDeleted: { $ne: true } }).select('_id').lean();
      if (exist) {
        return res.status(400).json({
          success: false,
          message: `Statute with SR #${cleanSr} already exists.`
        });
      }
      s.srNumber = cleanSr;
    } else {
      s.srNumber = originalSr;
    }
    if (s.srNumber) {
      const parsed = parseInt(String(s.srNumber).replace(/\D+/g, ''), 10);
      s.srNumberInt = !isNaN(parsed) ? parsed : null;
    }

    if (department !== undefined) s.department = department;
    if (chapter !== undefined) s.chapter = chapter;
    if (display !== undefined) s.display = display;
    if (status !== undefined) s.status = status;
    if (law !== undefined) s.law = law;
    if (section !== undefined) s.section = section;
    if (heading !== undefined) s.heading = heading;
    if (blocks !== undefined) s.blocks = sanitizeBlocksAttachments(blocks);

    await s.save();
    invalidateStatuteCaches();
    logger.info(`[Statute Updated] SR #${s.srNumber} updated.`);

    return res.status(200).json({
      success: true,
      message: 'Statute record updated successfully.',
      data: formatStatuteForFrontend(s)
    });
  } catch (error) {
    next(error);
  }
};

export const deleteStatute = async (req, res, next) => {
  try {
    const { id } = req.params;

    const query = mongoose.isValidObjectId(id)
      ? { _id: id, isDeleted: { $ne: true } }
      : {
          $or: [
            { statuteId: id },
            { statute_id: id },
            { srNumber: id }
          ],
          isDeleted: { $ne: true }
        };

    const s = await Statute.findOne(query);
    if (!s) {
      return res.status(404).json({
        success: false,
        message: 'Statute record not found.'
      });
    }

    s.isDeleted = true;
    s.deletedAt = new Date();
    await s.save();

    await adjustSrOnDelete(Statute, s, { srField: 'srNumber', intField: 'srNumberInt', isString: true, counterName: 'statute' });

    invalidateStatuteCaches();
    logger.info(`[Statute Deleted] ID ${s.statuteId || s.srNumber} soft-deleted and SR# auto-adjusted.`);

    return res.status(200).json({
      success: true,
      message: `Statute record deleted successfully and SR# auto-adjusted.`,
      id: s._id
    });
  } catch (error) {
    next(error);
  }
};

export const getDistinctLaws = async (req, res, next) => {
  try {
    const cleanLaws = await getCachedDistinctLawList();
    return res.status(200).json({
      success: true,
      data: cleanLaws
    });
  } catch (error) {
    next(error);
  }
};


/**
 * Update latest fromDate of all statutes belonging to a specified law
 */
export const updateLawDate = async (req, res, next) => {
  try {
    const { law, date } = req.body;
    if (!law || !date) {
      return res.status(400).json({
        success: false,
        message: 'Law and Date are required.'
      });
    }

    const trimmedLaw = String(law).trim();
    let formattedDate = date;
    const d = new Date(date);
    if (!isNaN(d.getTime())) {
      formattedDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    const lawRegex = new RegExp(`^${escapeRegex(trimmedLaw)}$`, 'i');

    const totalCount = await Statute.countDocuments({ law: lawRegex, isDeleted: { $ne: true } });
    if (totalCount === 0) {
      return res.status(404).json({
        success: false,
        message: `No statute records found for law "${trimmedLaw}".`
      });
    }

    // Update blocks.0.fromDate for records with existing blocks
    await Statute.updateMany(
      { law: lawRegex, 'blocks.0': { $exists: true }, isDeleted: { $ne: true } },
      { $set: { 'blocks.0.fromDate': formattedDate } }
    );

    // Initialize block with fromDate for records without blocks
    await Statute.updateMany(
      { law: lawRegex, 'blocks.0': { $exists: false }, isDeleted: { $ne: true } },
      { $set: { blocks: [{ fromDate: formattedDate, sectionHeading: '', detail: '', attachments: [] }] } }
    );

    invalidateStatuteCaches();
    logger.info(`[Statute Law Date Updated] Law "${trimmedLaw}" updated with fromDate "${formattedDate}" across ${totalCount} records.`);

    return res.status(200).json({
      success: true,
      message: `Updated date to "${formattedDate}" for law "${trimmedLaw}" across ${totalCount} records.`,
      updatedCount: totalCount,
      date: formattedDate
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Retrieves latest statute metadata (law, chapter, heading) for prefilling new entries
 */
export const getLatestStatuteMeta = async (req, res, next) => {
  try {
    const { law: targetLaw } = req.query;
    const cleanLaw = String(targetLaw || '').trim();
    const cacheKey = cleanLaw.toLowerCase();

    if (cacheKey && statuteMetaCache.has(cacheKey)) {
      const hit = statuteMetaCache.get(cacheKey);
      if (Date.now() - hit.ts < STATUTE_META_CACHE_TTL_MS) {
        return res.status(200).json({ success: true, data: hit.data });
      }
      statuteMetaCache.delete(cacheKey);
    }

    let lawStatute = null;
    if (cleanLaw) {
      // 1. High-speed exact index seek (< 2ms)
      lawStatute = await Statute.findOne({
        isDeleted: { $ne: true },
        law: cleanLaw
      })
        .sort({ srNumberInt: -1, _id: -1 })
        .select('srNumber srNumberInt law chapter heading department section blocks')
        .lean();

      if (!lawStatute) {
        // 2. Case-insensitive exact regex fallback
        lawStatute = await Statute.findOne({
          isDeleted: { $ne: true },
          law: new RegExp('^' + escapeRegex(cleanLaw) + '$', 'i')
        })
          .sort({ srNumberInt: -1, _id: -1 })
          .select('srNumber srNumberInt law chapter heading department section blocks')
          .lean();
      }
    }

    let law = (lawStatute?.law || cleanLaw).trim();
    let chapter = (lawStatute?.chapter || '').trim();
    let heading = (lawStatute?.heading || lawStatute?.blocks?.[0]?.sectionHeading || '').trim();
    let department = (lawStatute?.department || 'tax').toLowerCase().trim();

    // If chapter or heading missing for this law, seek latest filled record for this law
    if (cleanLaw && (!chapter || !heading)) {
      const filled = await Statute.findOne({
        isDeleted: { $ne: true },
        law: lawStatute?.law || cleanLaw,
        $or: [
          { chapter: { $exists: true, $nin: ['', null] } },
          { heading: { $exists: true, $nin: ['', null] } }
        ]
      })
        .sort({ srNumberInt: -1, _id: -1 })
        .select('chapter heading department')
        .lean();

      if (filled) {
        if (!chapter && filled.chapter) chapter = filled.chapter.trim();
        if (!heading && filled.heading) heading = filled.heading.trim();
        if (filled.department) department = filled.department.toLowerCase().trim();
      }
    }

    // Global fallback only if still empty
    let latestGlobal = null;
    if (!law || !chapter) {
      latestGlobal = await Statute.findOne({ isDeleted: { $ne: true } })
        .sort({ srNumberInt: -1, _id: -1 })
        .select('law chapter heading department blocks')
        .lean();

      if (latestGlobal) {
        if (!law) law = (latestGlobal.law || '').trim();
        if (!chapter) chapter = (latestGlobal.chapter || '').trim();
        if (!heading) heading = (latestGlobal.heading || latestGlobal.blocks?.[0]?.sectionHeading || '').trim();
        if (latestGlobal.department) department = latestGlobal.department.toLowerCase().trim();
      }
    }

    const lastEntryDate = extractStatuteDate(lawStatute) || extractStatuteDate(latestGlobal);
    const payload = {
      law,
      chapter,
      heading,
      department,
      srNumber: lawStatute?.srNumber || '',
      lastEntryDate
    };

    if (cacheKey) {
      if (statuteMetaCache.size >= STATUTE_META_CACHE_MAX) {
        const oldestKey = statuteMetaCache.keys().next().value;
        statuteMetaCache.delete(oldestKey);
      }
      statuteMetaCache.set(cacheKey, { ts: Date.now(), data: payload });
    }

    return res.status(200).json({
      success: true,
      data: payload
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Upload single attachment document for a statute provision block
 */
export const uploadStatuteAttachment = async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded.' });
    }
    const relativeUrl = `/uploads/reference_views/${req.file.filename}`;
    return res.status(200).json({
      success: true,
      url: relativeUrl,
      name: req.file.originalname,
      originalName: req.file.originalname,
      size: req.file.size,
      mimetype: req.file.mimetype,
      type: req.file.mimetype
    });
  } catch (err) {
    next(err);
  }
};

const ORDINAL_SECTION_MAP = {
  first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3,
  fourth: 4, '4th': 4, fifth: 5, '5th': 5, sixth: 6, '6th': 6,
  seventh: 7, '7th': 7, eighth: 8, '8th': 8, ninth: 9, '9th': 9,
  tenth: 10, '10th': 10, eleventh: 11, '11th': 11, twelfth: 12, '12th': 12,
  thirteenth: 13, '13th': 13, fourteenth: 14, '14th': 14, fifteenth: 15, '15th': 15,
  sixteenth: 16, '16th': 16, seventeenth: 17, '17th': 17, eighteenth: 18, '18th': 18,
  nineteenth: 19, '19th': 19, twentieth: 20, '20th': 20,
  i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10,
  xi: 11, xii: 12, xiii: 13, xiv: 14, xv: 15, xvi: 16, xvii: 17, xviii: 18, xix: 19, xx: 20
};

const parseNaturalSectionKey = (sec) => {
  if (!sec) return { type: 3, num: 0, suffix: '' };
  const s = String(sec).trim().toLowerCase();

  const schedMatch =
    s.match(/^(?:the\s+)?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|\d+(?:st|nd|rd|th)?|[ivxlcdm]+)\s*schedule/i) ||
    s.match(/^schedule\s+(?:no\.?\s*)?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|\d+(?:st|nd|rd|th)?|[ivxlcdm]+)/i);

  if (schedMatch) {
    const rawWord = schedMatch[1].toLowerCase();
    const cleanDigit = rawWord.replace(/^(\d+)(?:st|nd|rd|th)$/, '$1');
    const num = ORDINAL_SECTION_MAP[rawWord] || parseInt(cleanDigit, 10) || 999;
    return { type: 2, num, suffix: s };
  }

  const cleanSec = s.replace(/^(?:section|sec|art|article)\.?\s*/i, '').trim();
  const numMatch = cleanSec.match(/^(\d+)(.*)$/);
  if (numMatch) {
    return { type: 1, num: parseInt(numMatch[1], 10), suffix: numMatch[2].trim() };
  }

  if (s.includes('schedule')) {
    return { type: 2, num: 999, suffix: s };
  }

  return { type: 1, num: 999999, suffix: s };
};

const compareStatuteSectionsAsc = (a, b) => {
  const pA = parseNaturalSectionKey(a.section);
  const pB = parseNaturalSectionKey(b.section);
  if (pA.type !== pB.type) return pA.type - pB.type;
  if (pA.num !== pB.num) return pA.num - pB.num;
  const cmp = pA.suffix.localeCompare(pB.suffix, undefined, { numeric: true, sensitivity: 'base' });
  if (cmp !== 0) return cmp;
  return Number(a.srNumberInt || a.srNumber || 0) - Number(b.srNumberInt || b.srNumber || 0);
};

/**
 * Admin-only: Export all sections for a single selected Law in ascending section order
 */
export const exportStatutesByLaw = async (req, res, next) => {
  try {
    const rawLaw = (req.query.law || '').trim();
    if (!rawLaw) {
      return res.status(400).json({ success: false, message: 'Please select a Law to export.' });
    }

    const distinctLaws = await getCachedDistinctLawList();
    const targetLower = rawLaw.toLowerCase();
    const exactMatch = distinctLaws.find((l) => l.toLowerCase() === targetLower);
    const lawFilter = exactMatch || new RegExp(`^${escapeRegex(rawLaw)}$`, 'i');

    const records = await Statute.find({
      isDeleted: { $ne: true },
      law: lawFilter
    })
      .select('statuteId statute_id srNumber srNumberInt law chapter section heading department blocks createdAt')
      .lean();

    records.sort(compareStatuteSectionsAsc);
    const data = records.map(formatStatuteForFrontend);

    return res.status(200).json({
      success: true,
      law: exactMatch || rawLaw,
      count: data.length,
      data
    });
  } catch (error) {
    next(error);
  }
};

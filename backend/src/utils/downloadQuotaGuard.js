import User from '../models/User.js';
import UserActivity from '../models/UserActivity.js';
import { clearUserSessionCache } from '../middleware/authMiddleware.js';
import logger from './logger.js';

// In-memory daily quota cache: key = `${userId}:${activityType}:${YYYY-MM-DD}`
// Value = { seenIds: Set<string>, baseCount: number, initialized: boolean, ts: number }
const dailyQuotaCache = new Map();
const DAILY_QUOTA_CACHE_MAX = 5000;

// In-memory sequential scraping tracker: key = `${userId}`
const seqTrackerCache = new Map();
const SEQ_CACHE_MAX = 5000;

const getTodayKey = () => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const getStartOfToday = () => {
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return now;
};

const pruneMapIfNeeded = (map, maxSize) => {
  if (map.size <= maxSize) return;
  const excess = map.size - maxSize;
  let removed = 0;
  for (const k of map.keys()) {
    map.delete(k);
    removed++;
    if (removed >= excess) break;
  }
};

export const clearUserQuotaCache = (userId) => {
  if (!userId) return;
  const prefix = `${String(userId)}:`;
  for (const k of dailyQuotaCache.keys()) {
    if (k.startsWith(prefix)) dailyQuotaCache.delete(k);
  }
  seqTrackerCache.delete(String(userId));
};

const isUserExempt = (user) => {
  if (!user) return true;
  if (user.role === 'Administrator' || user.allowAllForms === true) return true;
  return false;
};

const getLimitForType = (user, activityType) => {
  if (activityType === 'statute') return Number(user.downloadLimitStatute) || 25;
  if (activityType === 'notification') return Number(user.downloadLimitNotification) || 25;
  return Number(user.downloadLimitCaseLaw) || 50;
};

const getTypeLabel = (activityType) => {
  if (activityType === 'statute') return 'Statute';
  if (activityType === 'notification') return 'Notification';
  return 'Case Law';
};

/**
 * Enforces the per-user daily download/view limit for Statutes, Notifications, and Case Laws.
 * Uses an in-memory daily cache seeded from UserActivity for < 0.2ms steady-state latency.
 */
export const enforceDailyDownloadQuota = async (req, activityType, docId) => {
  if (!req?.user) return { allowed: true };
  if (isUserExempt(req.user)) return { allowed: true };

  if (String(req.user.status).toUpperCase() === 'INACTIVE') {
    return {
      allowed: false,
      status: 403,
      message: 'Account suspended. Please contact administrator.'
    };
  }

  try {
    const userIdStr = String(req.user._id);
    const todayKey = getTodayKey();
    const cacheKey = `${userIdStr}:${activityType}:${todayKey}`;
    const limit = getLimitForType(req.user, activityType);
    const cleanDocId = docId ? String(docId).trim() : '';

    let entry = dailyQuotaCache.get(cacheKey);
    if (!entry) {
      // Prune stale day keys for this user
      const userPrefix = `${userIdStr}:${activityType}:`;
      for (const k of dailyQuotaCache.keys()) {
        if (k.startsWith(userPrefix) && k !== cacheKey) {
          dailyQuotaCache.delete(k);
        }
      }

      const startOfDay = getStartOfToday();
      const existingDocs = await UserActivity.distinct('documentId', {
        userId: req.user._id,
        activityType,
        dated: { $gte: startOfDay }
      }).catch(() => []);

      const seenIds = new Set((existingDocs || []).filter(Boolean).map(String));
      entry = { seenIds, baseCount: 0, ts: Date.now() };
      pruneMapIfNeeded(dailyQuotaCache, DAILY_QUOTA_CACHE_MAX);
      dailyQuotaCache.set(cacheKey, entry);
    }

    // Re-opening an already-viewed document today does not consume additional quota
    if (cleanDocId && entry.seenIds.has(cleanDocId)) {
      return { allowed: true, remaining: Math.max(0, limit - entry.seenIds.size) };
    }

    if (entry.seenIds.size >= limit) {
      const label = getTypeLabel(activityType);
      logger.warn(
        `[Daily Quota Exceeded] User ${req.user.username || req.user.loginId} (${userIdStr}) hit ${label} daily limit (${limit}).`
      );
      return {
        allowed: false,
        status: 429,
        message: `Daily ${label} download limit reached (${limit} per day). Please try again tomorrow or contact administration.`
      };
    }

    if (cleanDocId) {
      entry.seenIds.add(cleanDocId);
    } else {
      entry.seenIds.add(`__anon_${Date.now()}_${Math.random()}`);
    }
    entry.ts = Date.now();

    return { allowed: true, remaining: Math.max(0, limit - entry.seenIds.size) };
  } catch (err) {
    logger.error('Daily download quota check error:', err);
    return { allowed: true };
  }
};

const parsePrimaryCitationParts = (caseDoc) => {
  const raw = Array.isArray(caseDoc?.mapYearPage) && caseDoc.mapYearPage.length > 0
    ? String(caseDoc.mapYearPage[0])
    : '';
  const m = raw.match(/\b(19\d{2}|20\d{2})\s+([A-Za-z]+)\s+(\d+)\b/i);
  if (m) {
    return { year: parseInt(m[1], 10), mag: m[2].toUpperCase(), page: parseInt(m[3], 10) };
  }
  const pub = Array.isArray(caseDoc?.publications) && caseDoc.publications.length > 0
    ? caseDoc.publications[0]
    : null;
  if (pub && pub.year && pub.mag && pub.page) {
    const yr = parseInt(pub.year, 10);
    const pg = parseInt(pub.page, 10);
    if (!isNaN(yr) && !isNaN(pg)) {
      return { year: yr, mag: String(pub.mag).toUpperCase(), page: pg };
    }
  }
  return null;
};

/**
 * Detects sequential case law downloading by serial number (SLD # or Citation Page #).
 * Automatically blocks the user ID after the configured threshold (default 10).
 */
export const enforceSequentialScrapingGuard = async (req, caseDoc) => {
  if (!req?.user || isUserExempt(req.user)) return { allowed: true };

  if (String(req.user.status).toUpperCase() === 'INACTIVE') {
    return {
      allowed: false,
      status: 403,
      message: 'Account suspended. Please contact administrator.'
    };
  }

  try {
    const userIdStr = String(req.user._id);
    const threshold = Math.max(2, Number(req.user.sequentialDownloadBlockThreshold) || 10);

    let tracker = seqTrackerCache.get(userIdStr);
    if (!tracker) {
      tracker = {
        lastSr: Number(req.user.lastDownloadedCaseSr) || 0,
        lastCit: null,
        count: Number(req.user.sequentialDownloadCount) || 0
      };
      pruneMapIfNeeded(seqTrackerCache, SEQ_CACHE_MAX);
      seqTrackerCache.set(userIdStr, tracker);
    }

    const sldNum = parseInt(caseDoc?.sldNumber || caseDoc?.sldNumberInt || 0, 10);
    const citParts = parsePrimaryCitationParts(caseDoc);

    // Same document re-opened -> do not reset or increment
    const isSameSr = sldNum > 0 && tracker.lastSr > 0 && sldNum === tracker.lastSr;
    const isSameCit = citParts && tracker.lastCit &&
      citParts.year === tracker.lastCit.year &&
      citParts.mag === tracker.lastCit.mag &&
      citParts.page === tracker.lastCit.page;

    if (isSameSr || isSameCit) {
      return { allowed: true };
    }

    const isSequentialSr = sldNum > 0 && tracker.lastSr > 0 && Math.abs(sldNum - tracker.lastSr) === 1;
    const isSequentialCit = citParts && tracker.lastCit &&
      citParts.year === tracker.lastCit.year &&
      citParts.mag === tracker.lastCit.mag &&
      Math.abs(citParts.page - tracker.lastCit.page) === 1;

    if (isSequentialSr || isSequentialCit) {
      tracker.count = (tracker.count || 1) + 1;
      if (tracker.count >= threshold) {
        await User.updateOne(
          { _id: req.user._id },
          {
            $set: {
              status: 'INACTIVE',
              isSpammer: true,
              sequentialDownloadCount: tracker.count,
              ...(sldNum > 0 ? { lastDownloadedCaseSr: sldNum } : {})
            }
          }
        );
        clearUserSessionCache(req.user._id);
        clearUserQuotaCache(req.user._id);
        logger.warn(
          `[Anti-Scraping] Blocked user ${req.user.username || req.user.loginId} after ${tracker.count} sequential case law downloads (threshold: ${threshold}).`
        );
        return {
          allowed: false,
          status: 403,
          message: `Account blocked: Automated sequential case law downloading detected (${tracker.count} consecutive downloads). Contact administration.`
        };
      }
    } else {
      tracker.count = 1;
    }

    if (sldNum > 0) tracker.lastSr = sldNum;
    if (citParts) tracker.lastCit = citParts;

    // Persist asynchronously so normal viewing stays < 1ms
    User.updateOne(
      { _id: req.user._id },
      {
        $set: {
          sequentialDownloadCount: tracker.count,
          ...(sldNum > 0 ? { lastDownloadedCaseSr: sldNum } : {})
        }
      }
    ).catch(() => {});

    return { allowed: true };
  } catch (err) {
    logger.error('Sequential guard check error:', err);
    return { allowed: true };
  }
};

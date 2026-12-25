import City from '../models/City.js';
import PrincipleOfLaw from '../models/PrincipleOfLaw.js';
import LegalMaxim from '../models/LegalMaxim.js';
import LawSetting from '../models/LawSetting.js';
import SectionSetting from '../models/SectionSetting.js';
import Article from '../models/Article.js';
import Topic from '../models/Topic.js';
import WordPhrase from '../models/WordPhrase.js';
import LegalTerm from '../models/LegalTerm.js';
import Case from '../models/Case.js';
import Statute from '../models/Statute.js';
import Notification from '../models/Notification.js';
import logger from '../utils/logger.js';
import { PRIORITY_STATUTE_LAWS, sortLawDocsWithPriority } from '../utils/priorityOrdering.js';
import sharedApiCache from '../utils/memoryCache.js';
import { getCaseLawNamesSet } from './caseController.js';
import { deduplicateLawItems } from '../utils/lawDeduplicator.js';

const SETTINGS_CACHE_TTL_MS = 5 * 60 * 1000;

const escapeRegex = (string) => {
  if (string == null) return '';
  return String(string).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

const formatDateForCase = (dateInput) => {
  if (!dateInput) return null;
  if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())) {
    return dateInput.trim();
  }
  if (typeof dateInput === 'string' && dateInput.includes('T')) {
    const datePart = dateInput.split('T')[0];
    if (/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
      return datePart;
    }
  }
  const d = new Date(dateInput);
  if (isNaN(d.getTime())) return String(dateInput);
  return d.toISOString().split('T')[0];
};

/**
 * Propagates updated law date and name across all law cases in the database
 * where this law is referenced, ensuring the whole backend stays consistent.
 */
const syncLawToCases = async ({ oldName, newName, date }) => {
  try {
    const formattedDate = formatDateForCase(date);
    const targetNames = [oldName, newName].filter(Boolean).map(n => n.trim());
    const uniqueNames = [...new Set(targetNames)];

    if (uniqueNames.length === 0) return 0;

    // Build flexible matching pattern:
    // Matches exact name case-insensitively, or with optional commas and flexible whitespace
    const patternParts = uniqueNames.map(n => {
      const flex = escapeRegex(n).replace(/\\,/g, '[,]?').replace(/\s+/g, '\\s+');
      return `(?:^${flex}$)`;
    });
    const combinedRegex = new RegExp(patternParts.join('|'), 'i');

    const caseQuery = {
      $or: [
        { 'laws.lawStatute': combinedRegex },
        { principleLaw: combinedRegex }
      ],
      isDeleted: { $ne: true }
    };

    let modifiedCases = 0;

    // 1. Update Case documents at the root level (c.dated)
    if (formattedDate) {
      const caseUpdateRes = await Case.updateMany(caseQuery, {
        $set: { dated: formattedDate }
      });
      modifiedCases = caseUpdateRes.modifiedCount || 0;
    }

    // 2. Also update specific array elements inside laws: [ { lawStatute, section, dated, date } ]
    const arraySetFields = {};
    if (formattedDate) {
      arraySetFields['laws.$[elem].dated'] = formattedDate;
      arraySetFields['laws.$[elem].date'] = formattedDate;
    }
    if (newName && newName.trim() && oldName && oldName.trim() !== newName.trim()) {
      arraySetFields['laws.$[elem].lawStatute'] = newName.trim();
    }

    if (Object.keys(arraySetFields).length > 0) {
      await Case.updateMany(
        { 'laws.lawStatute': combinedRegex, isDeleted: { $ne: true } },
        { $set: arraySetFields },
        { arrayFilters: [{ 'elem.lawStatute': combinedRegex }] }
      );
    }

    // 3. If law was renamed, keep Statute and Notification models synchronized as well
    if (newName && newName.trim() && oldName && oldName.trim() !== newName.trim()) {
      await Promise.allSettled([
        Statute.updateMany({ law: combinedRegex }, { $set: { law: newName.trim() } }),
        Notification.updateMany({ lawStatute: combinedRegex }, { $set: { lawStatute: newName.trim() } })
      ]);
    }

    logger.info(`[Law Sync] Successfully synced law "${newName || oldName}" to ${modifiedCases} case(s). Date set to: ${formattedDate}`);
    return modifiedCases;
  } catch (err) {
    logger.error(`[Law Sync Error] Failed to sync law to cases: ${err.message}`);
    return 0;
  }
};


// Predefined Provinces in Pakistan
export const PROVINCES = [
  'Punjab',
  'Sindh',
  'Khyber Pakhtunkhwa',
  'Balochistan',
  'Islamabad Capital Territory',
  'Azad Jammu and Kashmir',
  'Gilgit-Baltistan',
];

// Initial Pakistan cities with province mappings
const INITIAL_CITIES = [
  { name: 'Burewala', province: 'Punjab' },
  { name: 'Gujar Khan', province: 'Punjab' },
  { name: 'Alipur', province: 'Punjab' },
  { name: 'Balochistan', province: 'Balochistan' },
  { name: 'Neelum', province: 'Azad Jammu and Kashmir' },
  { name: 'Bagh', province: 'Azad Jammu and Kashmir' },
  { name: 'Muzaffarabad', province: 'Azad Jammu and Kashmir' },
  { name: 'Mirpur', province: 'Azad Jammu and Kashmir' },
  { name: 'Sudhnati', province: 'Azad Jammu and Kashmir' },
  { name: 'Kotli', province: 'Azad Jammu and Kashmir' },
  { name: 'Rawalakot', province: 'Azad Jammu and Kashmir' },
  { name: 'Hattian Bala', province: 'Azad Jammu and Kashmir' },
  { name: 'Haveli', province: 'Azad Jammu and Kashmir' },
  { name: 'Bhimber', province: 'Azad Jammu and Kashmir' },
  { name: 'Karachi', province: 'Sindh' },
  { name: 'Lahore', province: 'Punjab' },
  { name: 'Islamabad', province: 'Islamabad Capital Territory' },
  { name: 'Faisalabad', province: 'Punjab' },
  { name: 'Rawalpindi', province: 'Punjab' },
  { name: 'Multan', province: 'Punjab' },
  { name: 'Peshawar', province: 'Khyber Pakhtunkhwa' },
  { name: 'Quetta', province: 'Balochistan' },
  { name: 'Gujranwala', province: 'Punjab' },
  { name: 'Sialkot', province: 'Punjab' },
  { name: 'Hyderabad', province: 'Sindh' },
  { name: 'Bahawalpur', province: 'Punjab' },
  { name: 'Sargodha', province: 'Punjab' },
  { name: 'Sukkur', province: 'Sindh' },
  { name: 'Larkana', province: 'Sindh' },
  { name: 'Sheikhupura', province: 'Punjab' },
  { name: 'Rahim Yar Khan', province: 'Punjab' },
  { name: 'Jhang', province: 'Punjab' },
  { name: 'Dera Ghazi Khan', province: 'Punjab' },
  { name: 'Gujrat', province: 'Punjab' },
  { name: 'Sahiwal', province: 'Punjab' },
  { name: 'Wah Cantonment', province: 'Punjab' },
  { name: 'Mardan', province: 'Khyber Pakhtunkhwa' },
  { name: 'Kasur', province: 'Punjab' },
  { name: 'Okara', province: 'Punjab' },
  { name: 'Mingora', province: 'Khyber Pakhtunkhwa' },
  { name: 'Nawabshah', province: 'Sindh' },
  { name: 'Chiniot', province: 'Punjab' },
  { name: 'Kotri', province: 'Sindh' },
  { name: 'Kamoke', province: 'Punjab' },
  { name: 'Hafizabad', province: 'Punjab' },
  { name: 'Sadiqabad', province: 'Punjab' },
  { name: 'Mirpur Khas', province: 'Sindh' },
  { name: 'Kohat', province: 'Khyber Pakhtunkhwa' },
  { name: 'Khanewal', province: 'Punjab' },
  { name: 'Dera Ismail Khan', province: 'Khyber Pakhtunkhwa' },
  { name: 'Turbat', province: 'Balochistan' },
  { name: 'Muzaffargarh', province: 'Punjab' },
  { name: 'Abbottabad', province: 'Khyber Pakhtunkhwa' },
  { name: 'Mandi Bahauddin', province: 'Punjab' },
  { name: 'Shikarpur', province: 'Sindh' },
  { name: 'Jacobabad', province: 'Sindh' },
  { name: 'Jhelum', province: 'Punjab' },
  { name: 'Khanpur', province: 'Punjab' },
  { name: 'Khairpur', province: 'Sindh' },
  { name: 'Khuzdar', province: 'Balochistan' },
  { name: 'Pakpattan', province: 'Punjab' },
  { name: 'Hub', province: 'Balochistan' },
  { name: 'Daska', province: 'Punjab' },
  { name: 'Gojra', province: 'Punjab' },
  { name: 'Dadu', province: 'Sindh' },
  { name: 'Muridke', province: 'Punjab' },
  { name: 'Bahawalnagar', province: 'Punjab' },
  { name: 'Samundri', province: 'Punjab' },
  { name: 'Tando Allahyar', province: 'Sindh' },
  { name: 'Tando Adam', province: 'Sindh' },
  { name: 'Jaranwala', province: 'Punjab' },
  { name: 'Chishtian', province: 'Punjab' },
  { name: 'Attock', province: 'Punjab' },
  { name: 'Vehari', province: 'Punjab' },
  { name: 'Kot Abdul Malik', province: 'Punjab' },
  { name: 'Ferozwala', province: 'Punjab' },
  { name: 'Chakwal', province: 'Punjab' },
  { name: 'Gujranwala Cantonment', province: 'Punjab' },
  { name: 'Kamalia', province: 'Punjab' },
  { name: 'Umerkot', province: 'Sindh' },
  { name: 'Ahmedpur East', province: 'Punjab' },
  { name: 'Kot Addu', province: 'Punjab' },
  { name: 'Wazirabad', province: 'Punjab' },
  { name: 'Mansehra', province: 'Khyber Pakhtunkhwa' },
  { name: 'Layyah', province: 'Punjab' },
  { name: 'Swabi', province: 'Khyber Pakhtunkhwa' },
  { name: 'Chaman', province: 'Balochistan' },
  { name: 'Taxila', province: 'Punjab' },
  { name: 'Nowshera', province: 'Khyber Pakhtunkhwa' },
  { name: 'Khushab', province: 'Punjab' },
  { name: 'Shahdadkot', province: 'Sindh' },
  { name: 'Mianwali', province: 'Punjab' },
  { name: 'Kabal', province: 'Khyber Pakhtunkhwa' },
  { name: 'Lodhran', province: 'Punjab' },
  { name: 'Hasilpur', province: 'Punjab' },
  { name: 'Charsadda', province: 'Khyber Pakhtunkhwa' },
  { name: 'Bhakkar', province: 'Punjab' },
  { name: 'Badin', province: 'Sindh' },
  { name: 'Arifwala', province: 'Punjab' },
  { name: 'Ghotki', province: 'Sindh' },
  { name: 'Sambrial', province: 'Punjab' },
  { name: 'Jatoi', province: 'Punjab' },
  { name: 'Haroonabad', province: 'Punjab' },
  { name: 'Daharki', province: 'Sindh' },
  { name: 'Narowal', province: 'Punjab' },
  { name: 'Tando Muhammad Khan', province: 'Sindh' },
  { name: 'Kamber Ali Khan', province: 'Sindh' },
  { name: 'Mirpur Mathelo', province: 'Sindh' },
  { name: 'Kandhkot', province: 'Sindh' },
  { name: 'Bhalwal', province: 'Punjab' },
  { name: 'Gwadar', province: 'Balochistan' },
  { name: 'Pattoki', province: 'Punjab' },
  { name: 'Haripur', province: 'Khyber Pakhtunkhwa' },
  { name: 'Shahdadpur', province: 'Sindh' },
  { name: 'Moro', province: 'Sindh' },
  { name: 'Mian Channu', province: 'Punjab' },
  { name: 'Kharian', province: 'Punjab' },
  { name: 'Pano Akil', province: 'Sindh' },
  { name: 'Shorkot', province: 'Punjab' },
  { name: 'Pasrur', province: 'Punjab' },
  { name: 'Dipalpur', province: 'Punjab' },
  { name: 'Fateh Jang', province: 'Punjab' },
  { name: 'Gilgit', province: 'Gilgit-Baltistan' },
  { name: 'Skardu', province: 'Gilgit-Baltistan' },
  { name: 'Hunza', province: 'Gilgit-Baltistan' },
  { name: 'Ghanche', province: 'Gilgit-Baltistan' },
  { name: 'Diamer', province: 'Gilgit-Baltistan' },
  { name: 'Astore', province: 'Gilgit-Baltistan' },
  { name: 'Ghizer', province: 'Gilgit-Baltistan' },
  { name: 'Nagar', province: 'Gilgit-Baltistan' },
  { name: 'Shigar', province: 'Gilgit-Baltistan' },
  { name: 'Kharmang', province: 'Gilgit-Baltistan' },
  { name: 'Zhob', province: 'Balochistan' },
  { name: 'Sibi', province: 'Balochistan' },
  { name: 'Loralai', province: 'Balochistan' },
  { name: 'Kharan', province: 'Balochistan' },
  { name: 'Dera Murad Jamali', province: 'Balochistan' },
  { name: 'Dera Allah Yar', province: 'Balochistan' },
  { name: 'Usta Mohammad', province: 'Balochistan' },
  { name: 'Ziarat', province: 'Balochistan' },
  { name: 'Pishin', province: 'Balochistan' },
  { name: 'Nushki', province: 'Balochistan' }
];

const INITIAL_PRINCIPLES = [
  { name: 'Zamindar meaning and status under agricultural income tax' },
  { name: 'Year, meaning of under fiscal statutes' },
  { name: 'Year of taxability of dividend income' },
  { name: 'Year means period of twelve months preceding the relevant previous year, and not period of twelve months ending on 31st December' },
  { name: 'Refund is an Amanah and cannot be refused on grounds of limitation' },
  { name: 'Tax authority must pass individualized speaking and reasoned orders' },
  { name: 'Interpretation of taxing statutes strict construction rule applies' },
  { name: 'No tax without clear authority of law Article 77 of Constitution' },
  { name: 'Right of appeal is a substantive statutory right not procedural' },
  { name: 'Natural justice audi alteram partem mandatory prior to adverse order' },
  { name: 'Exemption clauses in fiscal legislation to be construed strictly' },
  { name: 'Burden of proof on revenue authority alleging suppression of sales' }
];

const INITIAL_LAWS = PRIORITY_STATUTE_LAWS.map((name, idx) => ({
  name,
  ordering: idx + 1,
  court: 'Federal / Provincial'
}));

/**
 * Seed initial records if collections are empty
 */
export const seedInitialSettingsData = async () => {
  try {
    const cityCount = await City.countDocuments();
    if (cityCount === 0) {
      await City.insertMany(INITIAL_CITIES.map(c => ({ ...c, status: 'active' })));
    }

    const principleCount = await PrincipleOfLaw.countDocuments();
    if (principleCount === 0) {
      await PrincipleOfLaw.insertMany(INITIAL_PRINCIPLES.map(p => ({ ...p, status: 'active' })));
    }

    const lawCount = await LawSetting.countDocuments();
    if (lawCount === 0) {
      await LawSetting.insertMany(INITIAL_LAWS.map(l => ({ ...l, date: new Date(), status: 'active' })));
    }
  } catch (err) {
    console.error('Settings auto-seeding notice:', err.message);
  }
};

// Trigger auto-seed on module import
seedInitialSettingsData();

// ==========================================
// 1. CITIES CONTROLLER
// ==========================================

export const getCities = async (req, res, next) => {
  try {
    const { search = '', province = '', status = '', page, limit } = req.query;

    const filter = {};
    if (search.trim()) {
      filter.name = { $regex: search.trim(), $options: 'i' };
    }
    if (province.trim() && province !== 'All' && province !== 'all') {
      filter.province = province.trim();
    }
    if (status.trim() && status !== 'All' && status !== 'all') {
      filter.status = status.trim().toLowerCase();
    }

    const total = await City.countDocuments(filter);

    let query = City.find(filter).sort({ name: 1 });

    // Only paginate if page is explicitly provided
    if (page && limit) {
      const p = Math.max(1, parseInt(page, 10) || 1);
      const l = Math.max(1, parseInt(limit, 10) || 20);
      query = query.skip((p - 1) * l).limit(l);
    }

    const cities = await query;

    return res.status(200).json({
      success: true,
      total,
      data: cities,
    });
  } catch (err) {
    next(err);
  }
};

export const createCity = async (req, res, next) => {
  try {
    const { name, province, status } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'City Name is required.' });
    }
    if (!province || !province.trim()) {
      return res.status(400).json({ success: false, message: 'Province is required.' });
    }

    const existing = await City.findOne({ name: { $regex: `^${name.trim()}$`, $options: 'i' } });
    if (existing) {
      return res.status(400).json({ success: false, message: `City "${name.trim()}" already exists.` });
    }

    const city = await City.create({
      name: name.trim(),
      province: province.trim(),
      status: status === 'inactive' ? 'inactive' : 'active',
    });

    return res.status(201).json({
      success: true,
      message: 'City created successfully',
      data: city,
    });
  } catch (err) {
    next(err);
  }
};

export const updateCity = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { name, province, status } = req.body;

    const city = await City.findById(id);
    if (!city) {
      return res.status(404).json({ success: false, message: 'City not found' });
    }

    if (name && name.trim()) {
      const existing = await City.findOne({ 
        name: { $regex: `^${name.trim()}$`, $options: 'i' },
        _id: { $ne: id }
      });
      if (existing) {
        return res.status(400).json({ success: false, message: `City "${name.trim()}" already exists.` });
      }
      city.name = name.trim();
    }

    if (province && province.trim()) {
      city.province = province.trim();
    }
    if (status) {
      city.status = status === 'inactive' ? 'inactive' : 'active';
    }

    await city.save();

    return res.status(200).json({
      success: true,
      message: 'City updated successfully',
      data: city,
    });
  } catch (err) {
    next(err);
  }
};

export const deleteCity = async (req, res, next) => {
  try {
    const { id } = req.params;
    const city = await City.findByIdAndDelete(id);
    if (!city) {
      return res.status(404).json({ success: false, message: 'City not found' });
    }

    return res.status(200).json({
      success: true,
      message: 'City deleted successfully',
      data: { id },
    });
  } catch (err) {
    next(err);
  }
};

// ==========================================
// 2. PRINCIPLE OF LAWS CONTROLLER
// ==========================================

export const getPrinciples = async (req, res, next) => {
  try {
    const { search = '', status = '', page, limit } = req.query;

    const filter = {};
    if (search.trim()) {
      filter.name = { $regex: search.trim(), $options: 'i' };
    }
    if (status.trim() && status !== 'All' && status !== 'all') {
      filter.status = status.trim().toLowerCase();
    }

    const total = await PrincipleOfLaw.countDocuments(filter);
    let query = PrincipleOfLaw.find(filter).sort({ name: 1 });

    if (page && limit) {
      const p = Math.max(1, parseInt(page, 10) || 1);
      const l = Math.max(1, parseInt(limit, 10) || 20);
      query = query.skip((p - 1) * l).limit(l);
    }

    const principles = await query;

    return res.status(200).json({
      success: true,
      total,
      data: principles,
    });
  } catch (err) {
    next(err);
  }
};

export const createPrinciple = async (req, res, next) => {
  try {
    const { name, status } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Law / Principle Name is required.' });
    }

    const existing = await PrincipleOfLaw.findOne({ name: { $regex: `^${name.trim()}$`, $options: 'i' } });
    if (existing) {
      return res.status(400).json({ success: false, message: 'This Principle of Law already exists.' });
    }

    const principle = await PrincipleOfLaw.create({
      name: name.trim(),
      status: status === 'inactive' ? 'inactive' : 'active',
    });

    return res.status(201).json({
      success: true,
      message: 'Principle of Law created successfully',
      data: principle,
    });
  } catch (err) {
    next(err);
  }
};

export const updatePrinciple = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { name, status } = req.body;

    const principle = await PrincipleOfLaw.findById(id);
    if (!principle) {
      return res.status(404).json({ success: false, message: 'Principle of Law not found' });
    }

    if (name && name.trim()) {
      const existing = await PrincipleOfLaw.findOne({ 
        name: { $regex: `^${name.trim()}$`, $options: 'i' },
        _id: { $ne: id }
      });
      if (existing) {
        return res.status(400).json({ success: false, message: 'This Principle of Law already exists.' });
      }
      principle.name = name.trim();
    }

    if (status) {
      principle.status = status === 'inactive' ? 'inactive' : 'active';
    }

    await principle.save();

    return res.status(200).json({
      success: true,
      message: 'Principle of Law updated successfully',
      data: principle,
    });
  } catch (err) {
    next(err);
  }
};

export const deletePrinciple = async (req, res, next) => {
  try {
    const { id } = req.params;
    const principle = await PrincipleOfLaw.findByIdAndDelete(id);
    if (!principle) {
      return res.status(404).json({ success: false, message: 'Principle of Law not found' });
    }

    return res.status(200).json({
      success: true,
      message: 'Principle of Law deleted successfully',
      data: { id },
    });
  } catch (err) {
    next(err);
  }
};

// ==========================================
// 3. LAWS / STATUTES CONTROLLER
// ==========================================

export const getLaws = async (req, res, next) => {
  try {
    const { search = '', court = '', status = '', page, limit } = req.query;
    const cacheKey = `settings:laws:${status}|${court}|${search}|${page || ''}|${limit || ''}`;
    const cachedJson = sharedApiCache.get(cacheKey);
    if (cachedJson) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.status(200).send(cachedJson);
    }

    const filter = {};
    if (search.trim()) {
      filter.name = { $regex: escapeRegex(search.trim()), $options: 'i' };
    }
    if (court.trim() && court !== 'All' && court !== 'all') {
      filter.court = { $regex: escapeRegex(court.trim()), $options: 'i' };
    }
    if (status.trim() && status !== 'All' && status !== 'all') {
      filter.status = status.trim().toLowerCase();
    }

    const isUnfiltered = Object.keys(filter).length === 0;
    let query = LawSetting.find(filter).select('name ordering court status').sort({ ordering: 1, name: 1 });

    if (page && limit) {
      const p = Math.max(1, parseInt(page, 10) || 1);
      const l = Math.max(1, parseInt(limit, 10) || 20);
      query = query.skip((p - 1) * l).limit(l);
    } else if (limit) {
      const l = Math.max(1, parseInt(limit, 10) || 10000);
      query = query.limit(l);
    }

    const [total, rawLaws] = await Promise.all([
      isUnfiltered ? LawSetting.estimatedDocumentCount() : LawSetting.countDocuments(filter),
      query.lean()
    ]);

    let finalLaws = (!page && !search.trim() && (!court.trim() || court === 'All' || court === 'all'))
      ? sortLawDocsWithPriority(rawLaws)
      : rawLaws;

    if (!page) {
      const caseLawSet = await getCaseLawNamesSet().catch(() => new Set());
      finalLaws = deduplicateLawItems(finalLaws, caseLawSet, (l) => l?.name || '');
    }

    const payload = {
      success: true,
      total: !page ? finalLaws.length : total,
      data: finalLaws,
    };
    const serialized = JSON.stringify(payload);
    sharedApiCache.set(cacheKey, serialized, SETTINGS_CACHE_TTL_MS);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(200).send(serialized);
  } catch (err) {
    next(err);
  }
};

export const createLaw = async (req, res, next) => {
  try {
    const { name, ordering, date, court, status, swapWithId } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Law / Statute Name is required.' });
    }

    const existing = await LawSetting.findOne({ name: { $regex: `^${name.trim()}$`, $options: 'i' } });
    if (existing) {
      return res.status(400).json({ success: false, message: 'This Law / Statute already exists.' });
    }

    const targetOrder = Number(ordering) || 1;

    if (swapWithId) {
      const conflictingLaw = await LawSetting.findById(swapWithId);
      if (conflictingLaw) {
        const highestLaw = await LawSetting.findOne().sort({ ordering: -1 });
        conflictingLaw.ordering = (highestLaw && highestLaw.ordering ? highestLaw.ordering : targetOrder) + 1;
        await conflictingLaw.save();
      }
    }

    const law = await LawSetting.create({
      name: name.trim(),
      ordering: targetOrder,
      date: date ? new Date(date) : new Date(),
      court: court ? court.trim() : '',
      status: status === 'inactive' ? 'inactive' : 'active',
    });
    sharedApiCache.invalidatePrefix('settings:laws:');

    let casesUpdated = 0;
    if (law.date) {
      casesUpdated = await syncLawToCases({
        oldName: law.name,
        newName: law.name,
        date: law.date,
      });
    }

    return res.status(201).json({
      success: true,
      message: 'Law / Statute created successfully',
      data: law,
      casesUpdated,
    });
  } catch (err) {
    next(err);
  }
};

export const updateLaw = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { name, ordering, date, court, status, swapWithId } = req.body;

    const law = await LawSetting.findById(id);
    if (!law) {
      return res.status(404).json({ success: false, message: 'Law / Statute not found' });
    }

    const oldName = law.name;
    const oldDate = law.date;

    if (name && name.trim()) {
      const existing = await LawSetting.findOne({ 
        name: { $regex: `^${name.trim()}$`, $options: 'i' },
        _id: { $ne: id }
      });
      if (existing) {
        return res.status(400).json({ success: false, message: 'This Law / Statute already exists.' });
      }
      law.name = name.trim();
    }

    if (swapWithId) {
      const conflictingLaw = await LawSetting.findById(swapWithId);
      if (conflictingLaw) {
        const oldOrdering = law.ordering;
        conflictingLaw.ordering = oldOrdering;
        await conflictingLaw.save();
      }
    }

    if (ordering !== undefined) {
      law.ordering = Number(ordering) || 1;
    }
    if (date) {
      law.date = new Date(date);
    }
    if (court !== undefined) {
      law.court = court ? court.trim() : '';
    }
    if (status) {
      law.status = status === 'inactive' ? 'inactive' : 'active';
    }

    await law.save();
    sharedApiCache.invalidatePrefix('settings:laws:');

    // Propagate date (and name if changed) to all law cases where this law is used
    let casesUpdated = 0;
    if (date !== undefined || (name && name.trim() !== oldName)) {
      casesUpdated = await syncLawToCases({
        oldName,
        newName: law.name,
        date: law.date,
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Law / Statute updated successfully',
      data: law,
      casesUpdated,
    });
  } catch (err) {
    next(err);
  }
};

export const deleteLaw = async (req, res, next) => {
  try {
    const { id } = req.params;
    const law = await LawSetting.findByIdAndDelete(id);
    if (!law) {
      return res.status(404).json({ success: false, message: 'Law / Statute not found' });
    }
    sharedApiCache.invalidatePrefix('settings:laws:');

    return res.status(200).json({
      success: true,
      message: 'Law / Statute deleted successfully',
      data: { id },
    });
  } catch (err) {
    next(err);
  }
};

export const swapLawOrdering = async (req, res, next) => {
  try {
    const { lawId1, lawId2 } = req.body;
    if (!lawId1 || !lawId2) {
      return res.status(400).json({ success: false, message: 'Both law IDs are required to swap ordering.' });
    }

    const law1 = await LawSetting.findById(lawId1);
    const law2 = await LawSetting.findById(lawId2);
    if (!law1 || !law2) {
      return res.status(404).json({ success: false, message: 'One or both laws not found.' });
    }

    const temp = law1.ordering;
    law1.ordering = law2.ordering;
    law2.ordering = temp;
    await law1.save();
    await law2.save();
    sharedApiCache.invalidatePrefix('settings:laws:');

    return res.status(200).json({
      success: true,
      message: `Successfully swapped ordering between "${law1.name}" (now ${law1.ordering}) and "${law2.name}" (now ${law2.ordering}).`,
      data: { law1, law2 }
    });
  } catch (err) {
    next(err);
  }
};

// ==========================================
// 8. LEGAL MAXIMS CRUD CONTROLLERS
// ==========================================

export const getLegalMaxims = async (req, res, next) => {
  try {
    const { search = '', status = '', letter = '', page, limit, all } = req.query;
    const cacheKey = `settings:maxims:${all || ''}|${letter}|${status}|${search}|${page || ''}|${limit || ''}`;
    const cached = sharedApiCache.get(cacheKey);
    if (cached) {
      return res.status(200).json(cached);
    }

    const filter = {};
    if (letter && letter.trim() && letter.trim().toUpperCase() !== 'ALL') {
      filter.name = new RegExp(`^${escapeRegex(letter.trim())}`, 'i');
    }

    if (search.trim()) {
      const sRegex = new RegExp(escapeRegex(search.trim()), 'i');
      if (filter.name) {
        filter.$and = [
          { name: filter.name },
          { $or: [{ name: sRegex }, { meaning: sRegex }] }
        ];
        delete filter.name;
      } else {
        filter.$or = [
          { name: sRegex },
          { meaning: sRegex }
        ];
      }
    }
    if (status.trim() && status !== 'All' && status !== 'all') {
      filter.status = status.trim().toLowerCase();
    }

    const isUnfiltered = Object.keys(filter).length === 0;
    let query = LegalMaxim.find(filter).sort({ srNumber: 1, name: 1 });

    if (all === 'true') {
      // return all without limit
    } else if (page && limit) {
      const p = Math.max(1, parseInt(page, 10) || 1);
      const l = Math.max(1, parseInt(limit, 10) || 50);
      query = query.skip((p - 1) * l).limit(l);
    } else if (limit) {
      const l = Math.max(1, parseInt(limit, 10) || 5000);
      query = query.limit(l);
    }

    const [total, maxims] = await Promise.all([
      isUnfiltered ? LegalMaxim.estimatedDocumentCount() : LegalMaxim.countDocuments(filter),
      query.lean()
    ]);

    const payload = {
      success: true,
      total,
      data: maxims,
    };
    sharedApiCache.set(cacheKey, payload, SETTINGS_CACHE_TTL_MS);
    return res.status(200).json(payload);
  } catch (err) {
    next(err);
  }
};

export const createLegalMaxim = async (req, res, next) => {
  try {
    const { name, meaning = '', status, viewType = '', viewData = '', viewTitle = '', attachments = [], citations = [] } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Legal Maxim name is required.' });
    }

    const existing = await LegalMaxim.findOne({ name: { $regex: `^${escapeRegex(name.trim())}$`, $options: 'i' } });
    if (existing) {
      return res.status(400).json({ success: false, message: 'This Legal Maxim already exists.' });
    }

    const maxim = await LegalMaxim.create({
      name: name.trim(),
      meaning: String(meaning || '').trim(),
      status: status === 'inactive' ? 'inactive' : 'active',
      viewType: viewType || '',
      viewData: viewData ? String(viewData).trim() : '',
      viewTitle: viewTitle ? String(viewTitle).trim() : '',
      attachments: Array.isArray(attachments) ? attachments : [],
      citations: Array.isArray(citations) ? citations : [],
    });
    sharedApiCache.invalidatePrefix('settings:maxims:');

    return res.status(201).json({
      success: true,
      message: 'Legal Maxim created successfully',
      data: maxim,
    });
  } catch (err) {
    next(err);
  }
};

export const updateLegalMaxim = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { name, meaning, status, viewType, viewData, viewTitle, attachments, citations } = req.body;

    const maxim = await LegalMaxim.findById(id);
    if (!maxim) {
      return res.status(404).json({ success: false, message: 'Legal Maxim not found' });
    }

    if (name && name.trim()) {
      const existing = await LegalMaxim.findOne({ 
        name: { $regex: `^${escapeRegex(name.trim())}$`, $options: 'i' },
        _id: { $ne: id }
      });
      if (existing) {
        return res.status(400).json({ success: false, message: 'This Legal Maxim already exists.' });
      }
      maxim.name = name.trim();
    }

    if (meaning !== undefined) {
      maxim.meaning = String(meaning).trim();
    }

    if (status) {
      maxim.status = status === 'inactive' ? 'inactive' : 'active';
    }

    if (viewType !== undefined) {
      maxim.viewType = viewType;
    }
    if (viewData !== undefined) {
      maxim.viewData = String(viewData).trim();
    }
    if (viewTitle !== undefined) {
      maxim.viewTitle = String(viewTitle).trim();
    }
    if (attachments !== undefined) {
      maxim.attachments = Array.isArray(attachments) ? attachments : [];
    }
    if (citations !== undefined) {
      maxim.citations = Array.isArray(citations) ? citations : [];
    }

    await maxim.save();
    sharedApiCache.invalidatePrefix('settings:maxims:');

    return res.status(200).json({
      success: true,
      message: 'Legal Maxim updated successfully',
      data: maxim,
    });
  } catch (err) {
    next(err);
  }
};

export const deleteLegalMaxim = async (req, res, next) => {
  try {
    const { id } = req.params;
    const maxim = await LegalMaxim.findByIdAndDelete(id);
    if (!maxim) {
      return res.status(404).json({ success: false, message: 'Legal Maxim not found' });
    }
    sharedApiCache.invalidatePrefix('settings:maxims:');

    return res.status(200).json({
      success: true,
      message: 'Legal Maxim deleted successfully',
      data: maxim,
    });
  } catch (err) {
    next(err);
  }
};

// ==========================================
// 9. SECTIONS CONTROLLER
// ==========================================

export const getSections = async (req, res, next) => {
  try {
    const { search = '', status = '', page, limit } = req.query;
    const cacheKey = `settings:sections:${status}|${search}|${page || ''}|${limit || ''}`;
    const cachedJson = sharedApiCache.get(cacheKey);
    if (cachedJson) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.status(200).send(cachedJson);
    }

    const filter = {};
    if (search.trim()) {
      filter.name = { $regex: escapeRegex(search.trim()), $options: 'i' };
    }
    if (status.trim() && status !== 'All' && status !== 'all') {
      filter.status = status.trim().toLowerCase();
    }

    const isUnfiltered = Object.keys(filter).length === 0;
    let query = SectionSetting.find(filter).select('name ordering law status').sort({ ordering: 1, name: 1 });

    if (page && limit) {
      const p = Math.max(1, parseInt(page, 10) || 1);
      const l = Math.max(1, parseInt(limit, 10) || 20);
      query = query.skip((p - 1) * l).limit(l);
    } else if (limit) {
      const l = Math.max(1, parseInt(limit, 10) || 30000);
      query = query.limit(l);
    }

    const [total, sections] = await Promise.all([
      isUnfiltered ? SectionSetting.estimatedDocumentCount() : SectionSetting.countDocuments(filter),
      query.lean()
    ]);

    const payload = {
      success: true,
      total,
      data: sections,
    };
    const serialized = JSON.stringify(payload);
    sharedApiCache.set(cacheKey, serialized, SETTINGS_CACHE_TTL_MS);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(200).send(serialized);
  } catch (err) {
    next(err);
  }
};

export const createSection = async (req, res, next) => {
  try {
    const { name, ordering, law = '', status } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Section Number is required.' });
    }

    const cleanName = name.replace(/^\s*(?:section|sec\.?|s\.)\s*/i, '').trim();

    const existing = await SectionSetting.findOne({ name: { $regex: `^${escapeRegex(cleanName)}$`, $options: 'i' } });
    if (existing) {
      return res.status(400).json({ success: false, message: `Section "${cleanName}" already exists.` });
    }

    let targetOrder = Number(ordering);
    const isManualOrder = Boolean(req.body.isManualOrdering) || (req.body.ordering !== undefined && req.body.isCustomOrdering === true);

    // Intelligent sub-section placement:
    // If admin adds e.g. "1(B)(A)", check for parent "1(B)" or "1"
    let foundParentOrder = null;

    // Extract parent candidates (e.g. 1(B)(A) -> 1(B); 1(A) -> 1)
    const parenMatch = cleanName.match(/^(.*)(\([A-Za-z0-9]+\))$/);
    const letterMatch = cleanName.match(/^(.*[0-9]+[A-Za-z]?)[A-Za-z]$/);
    const candidates = [];
    if (parenMatch && parenMatch[1].trim()) candidates.push(parenMatch[1].trim());
    if (letterMatch && letterMatch[1].trim()) candidates.push(letterMatch[1].trim());

    for (const parentCandidate of candidates) {
      const parentSec = await SectionSetting.findOne({
        name: { $regex: `^${escapeRegex(parentCandidate)}$`, $options: 'i' }
      });
      if (parentSec) {
        // Find the last existing child or section starting with this parent candidate
        const lastChild = await SectionSetting.findOne({
          name: { $regex: `^${escapeRegex(parentCandidate)}`, $options: 'i' }
        }).sort({ ordering: -1 });

        foundParentOrder = (lastChild?.ordering || parentSec.ordering);
        break;
      }
    }

    if (foundParentOrder !== null && (!targetOrder || !isManualOrder)) {
      targetOrder = foundParentOrder + 1;
      // Shift all subsequent items down by 1
      await SectionSetting.updateMany(
        { ordering: { $gte: targetOrder } },
        { $inc: { ordering: 1 } }
      );
    } else if (targetOrder && !isNaN(targetOrder) && targetOrder > 0) {
      // Explicit manual order was provided
      await SectionSetting.updateMany(
        { ordering: { $gte: targetOrder } },
        { $inc: { ordering: 1 } }
      );
    } else {
      const highestSection = await SectionSetting.findOne().sort({ ordering: -1 });
      targetOrder = (highestSection && highestSection.ordering ? highestSection.ordering : 0) + 1;
    }

    const section = await SectionSetting.create({
      name: cleanName,
      ordering: targetOrder,
      law: law ? law.trim() : '',
      status: status === 'inactive' ? 'inactive' : 'active',
    });
    sharedApiCache.invalidatePrefix('settings:sections:');

    return res.status(201).json({
      success: true,
      message: `Section ${cleanName} created at order #${targetOrder}`,
      data: section,
    });
  } catch (err) {
    next(err);
  }
};

export const updateSection = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { name, ordering, law, status } = req.body;

    const section = await SectionSetting.findById(id);
    if (!section) {
      return res.status(404).json({ success: false, message: 'Section not found' });
    }

    if (name && name.trim()) {
      const cleanName = name.replace(/^\s*(?:section|sec\.?|s\.)\s*/i, '').trim();
      const existing = await SectionSetting.findOne({ 
        name: { $regex: `^${escapeRegex(cleanName)}$`, $options: 'i' },
        _id: { $ne: id }
      });
      if (existing) {
        return res.status(400).json({ success: false, message: `Section "${cleanName}" already exists.` });
      }
      section.name = cleanName;
    }

    if (ordering !== undefined) {
      const newOrder = Number(ordering);
      if (newOrder && !isNaN(newOrder) && newOrder !== section.ordering) {
        const oldOrder = section.ordering;
        if (newOrder < oldOrder) {
          // Shift items in [newOrder, oldOrder - 1] up by 1
          await SectionSetting.updateMany(
            { ordering: { $gte: newOrder, $lt: oldOrder }, _id: { $ne: id } },
            { $inc: { ordering: 1 } }
          );
        } else if (newOrder > oldOrder) {
          // Shift items in [oldOrder + 1, newOrder] down by 1
          await SectionSetting.updateMany(
            { ordering: { $gt: oldOrder, $lte: newOrder }, _id: { $ne: id } },
            { $inc: { ordering: -1 } }
          );
        }
        section.ordering = newOrder;
      }
    }

    if (law !== undefined) {
      section.law = law ? law.trim() : '';
    }
    if (status) {
      section.status = status === 'inactive' ? 'inactive' : 'active';
    }

    await section.save();
    sharedApiCache.invalidatePrefix('settings:sections:');

    return res.status(200).json({
      success: true,
      message: 'Section updated successfully',
      data: section,
    });
  } catch (err) {
    next(err);
  }
};

export const deleteSection = async (req, res, next) => {
  try {
    const { id } = req.params;
    const section = await SectionSetting.findByIdAndDelete(id);
    if (!section) {
      return res.status(404).json({ success: false, message: 'Section not found' });
    }
    sharedApiCache.invalidatePrefix('settings:sections:');

    return res.status(200).json({
      success: true,
      message: 'Section deleted successfully',
      data: { id },
    });
  } catch (err) {
    next(err);
  }
};

export const swapSectionOrdering = async (req, res, next) => {
  try {
    const { sectionId1, sectionId2 } = req.body;
    if (!sectionId1 || !sectionId2) {
      return res.status(400).json({ success: false, message: 'Both section IDs are required to swap ordering.' });
    }

    const s1 = await SectionSetting.findById(sectionId1);
    const s2 = await SectionSetting.findById(sectionId2);
    if (!s1 || !s2) {
      return res.status(404).json({ success: false, message: 'One or both sections not found.' });
    }

    const temp = s1.ordering;
    s1.ordering = s2.ordering;
    s2.ordering = temp;
    await s1.save();
    await s2.save();
    sharedApiCache.invalidatePrefix('settings:sections:');

    return res.status(200).json({
      success: true,
      message: `Successfully swapped ordering between "${s1.name}" (now ${s1.ordering}) and "${s2.name}" (now ${s2.ordering}).`,
      data: { s1, s2 }
    });
  } catch (err) {
    next(err);
  }
};

// ==========================================
// 6. ARTICLES CONTROLLER (3 Columns: Year, Title, Author)
// ==========================================
export const getArticles = async (req, res, next) => {
  try {
    const { search = '', year = '', page, limit, all } = req.query;
    const filter = {};
    if (search.trim()) {
      const sRegex = new RegExp(escapeRegex(search.trim()), 'i');
      filter.$or = [{ title: sRegex }, { author: sRegex }];
    }
    if (year.trim()) {
      filter.year = year.trim();
    }
    const total = await Article.countDocuments(filter);
    let query = Article.find(filter).sort({ year: -1, srNumber: 1, createdAt: -1 });
    if (all === 'true') {
      // return all
    } else if (page && limit) {
      const p = Math.max(1, parseInt(page, 10) || 1);
      const l = Math.max(1, parseInt(limit, 10) || 50);
      query = query.skip((p - 1) * l).limit(l);
    } else if (limit) {
      const l = Math.max(1, parseInt(limit, 10) || 50);
      query = query.limit(l);
    }
    const articles = await query.lean();
    return res.status(200).json({ success: true, total, data: articles });
  } catch (err) {
    next(err);
  }
};

export const createArticle = async (req, res, next) => {
  try {
    const { title, year = '', author = '', status = 'active', viewType = '', viewData = '', viewTitle = '', attachments = [], citations = [] } = req.body;
    if (!title || !title.trim()) {
      return res.status(400).json({ success: false, message: 'Article title is required.' });
    }
    const highest = await Article.findOne().sort({ srNumber: -1 });
    const nextSr = highest && highest.srNumber ? highest.srNumber + 1 : 1;
    const article = await Article.create({
      srNumber: nextSr,
      title: title.trim(),
      year: String(year).trim(),
      author: String(author).trim(),
      status: status === 'inactive' ? 'inactive' : 'active',
      viewType: viewType || '',
      viewData: viewData ? String(viewData).trim() : '',
      viewTitle: viewTitle ? String(viewTitle).trim() : '',
      attachments: Array.isArray(attachments) ? attachments : [],
      citations: Array.isArray(citations) ? citations : [],
    });
    return res.status(201).json({ success: true, message: 'Article created successfully', data: article });
  } catch (err) {
    next(err);
  }
};

export const updateArticle = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { title, year, author, status, viewType, viewData, viewTitle, attachments, citations } = req.body;
    const article = await Article.findById(id);
    if (!article) return res.status(404).json({ success: false, message: 'Article not found.' });
    if (title !== undefined) article.title = title.trim();
    if (year !== undefined) article.year = String(year).trim();
    if (author !== undefined) article.author = String(author).trim();
    if (status !== undefined) article.status = status;
    if (viewType !== undefined) article.viewType = viewType;
    if (viewData !== undefined) article.viewData = String(viewData).trim();
    if (viewTitle !== undefined) article.viewTitle = String(viewTitle).trim();
    if (attachments !== undefined) article.attachments = Array.isArray(attachments) ? attachments : [];
    if (citations !== undefined) article.citations = Array.isArray(citations) ? citations : [];
    await article.save();
    return res.status(200).json({ success: true, message: 'Article updated successfully', data: article });
  } catch (err) {
    next(err);
  }
};

export const deleteArticle = async (req, res, next) => {
  try {
    const { id } = req.params;
    const article = await Article.findByIdAndDelete(id);
    if (!article) return res.status(404).json({ success: false, message: 'Article not found.' });
    return res.status(200).json({ success: true, message: 'Article deleted successfully', data: { id } });
  } catch (err) {
    next(err);
  }
};

// ==========================================
// 7. TOPICS CONTROLLER (2 Columns: Sr. No, Heading)
// ==========================================
export const getTopics = async (req, res, next) => {
  try {
    const { search = '', page, limit, all } = req.query;
    const filter = {};
    if (search.trim()) {
      filter.heading = new RegExp(escapeRegex(search.trim()), 'i');
    }
    const total = await Topic.countDocuments(filter);
    let query = Topic.find(filter).sort({ srNumber: 1 });
    if (all === 'true') {
      // return all
    } else if (page && limit) {
      const p = Math.max(1, parseInt(page, 10) || 1);
      const l = Math.max(1, parseInt(limit, 10) || 50);
      query = query.skip((p - 1) * l).limit(l);
    } else if (limit) {
      const l = Math.max(1, parseInt(limit, 10) || 50);
      query = query.limit(l);
    }
    const topics = await query.lean();
    return res.status(200).json({ success: true, total, data: topics });
  } catch (err) {
    next(err);
  }
};

export const createTopic = async (req, res, next) => {
  try {
    const { heading, status = 'active', viewType = '', viewData = '', viewTitle = '', attachments = [], citations = [] } = req.body;
    if (!heading || !heading.trim()) {
      return res.status(400).json({ success: false, message: 'Topic heading is required.' });
    }
    const highest = await Topic.findOne().sort({ srNumber: -1 });
    const nextSr = highest && highest.srNumber ? highest.srNumber + 1 : 1;
    const topic = await Topic.create({
      srNumber: nextSr,
      heading: heading.trim(),
      status: status === 'inactive' ? 'inactive' : 'active',
      viewType: viewType || '',
      viewData: viewData ? String(viewData).trim() : '',
      viewTitle: viewTitle ? String(viewTitle).trim() : '',
      attachments: Array.isArray(attachments) ? attachments : [],
      citations: Array.isArray(citations) ? citations : [],
    });
    return res.status(201).json({ success: true, message: 'Topic created successfully', data: topic });
  } catch (err) {
    next(err);
  }
};

export const updateTopic = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { heading, status, viewType, viewData, viewTitle, attachments, citations } = req.body;
    const topic = await Topic.findById(id);
    if (!topic) return res.status(404).json({ success: false, message: 'Topic not found.' });
    if (heading !== undefined) topic.heading = heading.trim();
    if (status !== undefined) topic.status = status;
    if (viewType !== undefined) topic.viewType = viewType;
    if (viewData !== undefined) topic.viewData = String(viewData).trim();
    if (viewTitle !== undefined) topic.viewTitle = String(viewTitle).trim();
    if (attachments !== undefined) topic.attachments = Array.isArray(attachments) ? attachments : [];
    if (citations !== undefined) topic.citations = Array.isArray(citations) ? citations : [];
    await topic.save();
    return res.status(200).json({ success: true, message: 'Topic updated successfully', data: topic });
  } catch (err) {
    next(err);
  }
};

export const deleteTopic = async (req, res, next) => {
  try {
    const { id } = req.params;
    const topic = await Topic.findByIdAndDelete(id);
    if (!topic) return res.status(404).json({ success: false, message: 'Topic not found.' });
    return res.status(200).json({ success: true, message: 'Topic deleted successfully', data: { id } });
  } catch (err) {
    next(err);
  }
};

// ==========================================
// 8. WORDS & PHRASES CONTROLLER (2 Columns: Sr. No, Heading)
// ==========================================
export const getWordsPhrases = async (req, res, next) => {
  try {
    const { search = '', page, limit, all } = req.query;
    const filter = {};
    if (search.trim()) {
      filter.heading = new RegExp(escapeRegex(search.trim()), 'i');
    }
    const total = await WordPhrase.countDocuments(filter);
    let query = WordPhrase.find(filter).sort({ srNumber: 1 });
    if (all === 'true') {
      // return all
    } else if (page && limit) {
      const p = Math.max(1, parseInt(page, 10) || 1);
      const l = Math.max(1, parseInt(limit, 10) || 50);
      query = query.skip((p - 1) * l).limit(l);
    } else if (limit) {
      const l = Math.max(1, parseInt(limit, 10) || 50);
      query = query.limit(l);
    }
    const wordsPhrases = await query.lean();
    return res.status(200).json({ success: true, total, data: wordsPhrases });
  } catch (err) {
    next(err);
  }
};

export const createWordPhrase = async (req, res, next) => {
  try {
    const { heading, status = 'active', viewType = '', viewData = '', viewTitle = '', attachments = [], citations = [] } = req.body;
    if (!heading || !heading.trim()) {
      return res.status(400).json({ success: false, message: 'Word/phrase heading is required.' });
    }
    const highest = await WordPhrase.findOne().sort({ srNumber: -1 });
    const nextSr = highest && highest.srNumber ? highest.srNumber + 1 : 1;
    const wp = await WordPhrase.create({
      srNumber: nextSr,
      heading: heading.trim(),
      status: status === 'inactive' ? 'inactive' : 'active',
      viewType: viewType || '',
      viewData: viewData ? String(viewData).trim() : '',
      viewTitle: viewTitle ? String(viewTitle).trim() : '',
      attachments: Array.isArray(attachments) ? attachments : [],
      citations: Array.isArray(citations) ? citations : [],
    });
    return res.status(201).json({ success: true, message: 'Word/phrase created successfully', data: wp });
  } catch (err) {
    next(err);
  }
};

export const updateWordPhrase = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { heading, status, viewType, viewData, viewTitle, attachments, citations } = req.body;
    const wp = await WordPhrase.findById(id);
    if (!wp) return res.status(404).json({ success: false, message: 'Word/phrase not found.' });
    if (heading !== undefined) wp.heading = heading.trim();
    if (status !== undefined) wp.status = status;
    if (viewType !== undefined) wp.viewType = viewType;
    if (viewData !== undefined) wp.viewData = String(viewData).trim();
    if (viewTitle !== undefined) wp.viewTitle = String(viewTitle).trim();
    if (attachments !== undefined) wp.attachments = Array.isArray(attachments) ? attachments : [];
    if (citations !== undefined) wp.citations = Array.isArray(citations) ? citations : [];
    await wp.save();
    return res.status(200).json({ success: true, message: 'Word/phrase updated successfully', data: wp });
  } catch (err) {
    next(err);
  }
};

export const deleteWordPhrase = async (req, res, next) => {
  try {
    const { id } = req.params;
    const wp = await WordPhrase.findByIdAndDelete(id);
    if (!wp) return res.status(404).json({ success: false, message: 'Word/phrase not found.' });
    return res.status(200).json({ success: true, message: 'Word/phrase deleted successfully', data: { id } });
  } catch (err) {
    next(err);
  }
};

// ==========================================
// 9. LEGAL TERMS CONTROLLER (2 Columns: SR#, Heading)
// ==========================================
export const getLegalTerms = async (req, res, next) => {
  try {
    const { search = '', page, limit, all } = req.query;
    const filter = {};
    if (search.trim()) {
      filter.heading = new RegExp(escapeRegex(search.trim()), 'i');
    }
    const total = await LegalTerm.countDocuments(filter);
    let query = LegalTerm.find(filter).sort({ srNumber: 1 });
    if (all === 'true') {
      // return all
    } else if (page && limit) {
      const p = Math.max(1, parseInt(page, 10) || 1);
      const l = Math.max(1, parseInt(limit, 10) || 50);
      query = query.skip((p - 1) * l).limit(l);
    } else if (limit) {
      const l = Math.max(1, parseInt(limit, 10) || 50);
      query = query.limit(l);
    }
    const terms = await query.lean();
    return res.status(200).json({ success: true, total, data: terms });
  } catch (err) {
    next(err);
  }
};

export const createLegalTerm = async (req, res, next) => {
  try {
    const { heading, status = 'active', viewType = '', viewData = '', viewTitle = '', attachments = [], citations = [] } = req.body;
    if (!heading || !heading.trim()) {
      return res.status(400).json({ success: false, message: 'Legal term is required.' });
    }
    const highest = await LegalTerm.findOne().sort({ srNumber: -1 });
    const nextSr = highest && highest.srNumber ? highest.srNumber + 1 : 1;
    const lt = await LegalTerm.create({
      srNumber: nextSr,
      heading: heading.trim(),
      status: status === 'inactive' ? 'inactive' : 'active',
      viewType: viewType || '',
      viewData: viewData ? String(viewData).trim() : '',
      viewTitle: viewTitle ? String(viewTitle).trim() : '',
      attachments: Array.isArray(attachments) ? attachments : [],
      citations: Array.isArray(citations) ? citations : [],
    });
    return res.status(201).json({ success: true, message: 'Legal term created successfully', data: lt });
  } catch (err) {
    next(err);
  }
};

export const updateLegalTerm = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { heading, status, viewType, viewData, viewTitle, attachments, citations } = req.body;
    const lt = await LegalTerm.findById(id);
    if (!lt) return res.status(404).json({ success: false, message: 'Legal term not found.' });
    if (heading !== undefined) lt.heading = heading.trim();
    if (status !== undefined) lt.status = status;
    if (viewType !== undefined) lt.viewType = viewType;
    if (viewData !== undefined) lt.viewData = String(viewData).trim();
    if (viewTitle !== undefined) lt.viewTitle = String(viewTitle).trim();
    if (attachments !== undefined) lt.attachments = Array.isArray(attachments) ? attachments : [];
    if (citations !== undefined) lt.citations = Array.isArray(citations) ? citations : [];
    await lt.save();
    return res.status(200).json({ success: true, message: 'Legal term updated successfully', data: lt });
  } catch (err) {
    next(err);
  }
};

export const deleteLegalTerm = async (req, res, next) => {
  try {
    const { id } = req.params;
    const lt = await LegalTerm.findByIdAndDelete(id);
    if (!lt) return res.status(404).json({ success: false, message: 'Legal term not found.' });
    return res.status(200).json({ success: true, message: 'Legal term deleted successfully', data: { id } });
  } catch (err) {
    next(err);
  }
};

// ==========================================
// 10. REFERENCE ATTACHMENT UPLOAD CONTROLLER
// ==========================================
export const uploadReferenceView = async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded.' });
    }
    const relativeUrl = `/uploads/reference_views/${req.file.filename}`;
    return res.status(200).json({
      success: true,
      url: relativeUrl,
      originalName: req.file.originalname,
      size: req.file.size,
      mimetype: req.file.mimetype,
    });
  } catch (err) {
    next(err);
  }
};



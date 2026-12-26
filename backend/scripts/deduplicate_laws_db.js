import 'dotenv/config';
import mongoose from 'mongoose';
import LawSetting from '../src/models/LawSetting.js';
import Statute from '../src/models/Statute.js';
import Case from '../src/models/Case.js';
import { normalizeLawKey } from '../src/utils/lawDeduplicator.js';

const args = process.argv.slice(2);
const EXECUTE = args.includes('--execute');
const DRY_RUN = !EXECUTE;

const run = async () => {
  const mongoUri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('ERROR: MONGODB_URI is not set in backend/.env');
    process.exit(1);
  }

  await mongoose.connect(mongoUri);
  console.log(`Connected to MongoDB. Mode: ${DRY_RUN ? 'DRY-RUN (no changes)' : 'EXECUTE (updating DB)'}`);

  // 1. Gather all LawSetting entries
  const allLawSettings = await LawSetting.find({}).lean();
  const groups = new Map();
  for (const doc of allLawSettings) {
    const key = normalizeLawKey(doc.name);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(doc);
  }

  let duplicateGroups = 0;
  let deletedLawSettings = 0;
  let updatedStatutes = 0;
  let updatedCases = 0;

  for (const [key, docs] of groups.entries()) {
    if (docs.length <= 1) continue;
    duplicateGroups++;

    // Score each candidate by Case Law count first, then Statute count, then standard ", " formatting
    const scored = await Promise.all(
      docs.map(async (d) => {
        const [caseCount, statuteCount] = await Promise.all([
          Case.countDocuments({ isDeleted: false, 'laws.lawStatute': d.name }),
          Statute.countDocuments({ isDeleted: { $ne: true }, law: d.name })
        ]);
        const hasTightComma = /,\S/.test(d.name);
        return { doc: d, caseCount, statuteCount, hasTightComma };
      })
    );

    scored.sort((a, b) => {
      if (b.caseCount !== a.caseCount) return b.caseCount - a.caseCount;
      if (a.hasTightComma !== b.hasTightComma) return a.hasTightComma ? 1 : -1;
      return b.statuteCount - a.statuteCount;
    });

    const winner = scored[0];
    const losers = scored.slice(1);

    console.log(`\n[Duplicate Group] key="${key}"`);
    console.log(`  KEEP   : "${winner.doc.name}" (cases=${winner.caseCount}, statutes=${winner.statuteCount}, id=${winner.doc._id})`);

    for (const loser of losers) {
      console.log(`  REMOVE : "${loser.doc.name}" (cases=${loser.caseCount}, statutes=${loser.statuteCount}, id=${loser.doc._id})`);

      if (EXECUTE) {
        if (loser.statuteCount > 0) {
          const sRes = await Statute.updateMany(
            { isDeleted: { $ne: true }, law: loser.doc.name },
            { $set: { law: winner.doc.name } }
          );
          updatedStatutes += sRes.modifiedCount || 0;
        }
        if (loser.caseCount > 0) {
          const cRes = await Case.updateMany(
            { isDeleted: false, 'laws.lawStatute': loser.doc.name },
            { $set: { 'laws.$[elem].lawStatute': winner.doc.name } },
            { arrayFilters: [{ 'elem.lawStatute': loser.doc.name }] }
          );
          updatedCases += cRes.modifiedCount || 0;
        }
        await LawSetting.deleteOne({ _id: loser.doc._id });
        deletedLawSettings++;
      }
    }
  }

  // 2. Also normalize any Statute.law values that match a LawSetting winner by normalized key but differ in spacing
  const remainingWinners = await LawSetting.find({}).select('name').lean();
  const winnerByKey = new Map();
  for (const w of remainingWinners) {
    const k = normalizeLawKey(w.name);
    if (k && !winnerByKey.has(k)) winnerByKey.set(k, w.name);
  }

  const distinctStatuteLaws = await Statute.distinct('law', { isDeleted: { $ne: true } });
  for (const rawLaw of distinctStatuteLaws) {
    const clean = String(rawLaw || '').trim();
    const k = normalizeLawKey(clean);
    const canonical = winnerByKey.get(k);
    if (canonical && canonical !== clean) {
      console.log(`\n[Statute Law Normalize] "${clean}" -> "${canonical}"`);
      if (EXECUTE) {
        const sRes = await Statute.updateMany(
          { isDeleted: { $ne: true }, law: rawLaw },
          { $set: { law: canonical } }
        );
        updatedStatutes += sRes.modifiedCount || 0;
      }
    }
  }

  console.log('\n========================================');
  console.log(`Duplicate LawSetting groups found : ${duplicateGroups}`);
  console.log(`LawSetting duplicates removed     : ${deletedLawSettings}`);
  console.log(`Statute records normalized        : ${updatedStatutes}`);
  console.log(`Case Law references normalized    : ${updatedCases}`);
  console.log('========================================');

  await mongoose.disconnect();
};

run().catch((err) => {
  console.error('Deduplication error:', err);
  process.exit(1);
});

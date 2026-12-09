#!/usr/bin/env node

/**
 * One-time cleanup: remove orphaned student ids from batches.
 *
 * When a student was deleted, their id was left behind inside each batch's
 * `studentIds` array. That made the enrolled count (e.g. "8/30") higher than
 * the number of students actually shown in "Show All Students".
 *
 * This script loads every batch, drops any studentId that no longer matches a
 * real Student document, and saves the corrected array.
 *
 * Usage:  node scripts/cleanup-orphan-batch-students.js
 *   Add --dry-run to only report what would change without writing.
 */

require('dotenv').config({ path: '.env.local' });
const mongoose = require('mongoose');

const DRY_RUN = process.argv.includes('--dry-run');

async function main() {
  const uri = process.env.MONGODB_URL;
  if (!uri) {
    console.error('Missing MONGODB_URL in environment (.env.local)');
    process.exit(1);
  }

  await mongoose.connect(uri, { dbName: 'lms' });
  console.log(`✅ Connected to MongoDB (lms)${DRY_RUN ? '  [DRY RUN]' : ''}`);

  const db = mongoose.connection.db;
  const batches = db.collection('batches');
  const students = db.collection('students');

  // Set of all real student ids (as strings) for fast lookup.
  const studentDocs = await students.find({}, { projection: { _id: 1 } }).toArray();
  const liveIds = new Set(studentDocs.map((s) => s._id.toString()));
  console.log(`Found ${liveIds.size} existing students.`);

  const allBatches = await batches.find({}).toArray();
  console.log(`Scanning ${allBatches.length} batches...`);

  let batchesFixed = 0;
  let idsRemoved = 0;

  for (const batch of allBatches) {
    const ids = Array.isArray(batch.studentIds) ? batch.studentIds : [];
    const kept = ids.filter((id) => liveIds.has(id.toString()));

    if (kept.length !== ids.length) {
      const removed = ids.length - kept.length;
      idsRemoved += removed;
      batchesFixed += 1;
      console.log(
        `  • ${batch.batchName || batch._id}: ${ids.length} -> ${kept.length} (removed ${removed} orphan${removed === 1 ? '' : 's'})`
      );

      if (!DRY_RUN) {
        await batches.updateOne(
          { _id: batch._id },
          { $set: { studentIds: kept } }
        );
      }
    }
  }

  console.log('--------------------------------------------------');
  console.log(
    `${DRY_RUN ? 'Would fix' : 'Fixed'} ${batchesFixed} batch(es), ${DRY_RUN ? 'would remove' : 'removed'} ${idsRemoved} orphaned id(s).`
  );

  await mongoose.disconnect();
  process.exit(0);
}

main().catch((err) => {
  console.error('Cleanup failed:', err);
  process.exit(1);
});

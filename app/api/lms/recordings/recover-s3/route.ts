import { NextRequest, NextResponse } from 'next/server';
import { S3Client, ListObjectsV2Command, HeadObjectCommand } from '@aws-sdk/client-s3';
import { connectMongo } from '@/utils/mongodb';
const ArchivedRecording = require('@/models/ArchivedRecording');
const ModuleClass = require('@/models/ModuleClass');
const Batch = require('@/models/Batch');

/**
 * Recovers BBB recordings that were deleted from the BBB server but still exist
 * in S3 (bbb-recordings/<recordId>/recording.mp4), so they can be listed and
 * played again from the S3 backup.
 *
 * Why this is needed: the normal list is built live from BBB. Once a recording
 * is deleted from BBB we lose its batch/name/date metadata, so an S3 .mp4 on its
 * own cannot be attributed to a batch. This endpoint walks the S3 bucket and
 * tries to re-attribute each orphaned recording to a batch using:
 *   1. An existing ArchivedRecording snapshot (already recoverable).
 *   2. ModuleClass.recordings[].bbbRecordId (set by the recording worker).
 *   3. S3 object metadata (meetingid / batchid / classid), if the worker set it.
 *
 * Usage (admin):
 *   GET /api/lms/recordings/recover-s3            → dry run, reports what it found
 *   GET /api/lms/recordings/recover-s3?commit=1   → writes ArchivedRecording rows
 *
 * Recordings it cannot attribute are returned under `unattributed` with their
 * recordId, so they can be assigned manually.
 */

const S3_BUCKET = process.env.LMS_VIDEO_S3_BUCKET || '';
const S3_REGION = process.env.LMS_VIDEO_S3_REGION || 'ap-south-1';
const S3_PREFIX = 'bbb-recordings/';

const s3Client = new S3Client({
  region: S3_REGION,
  credentials: {
    accessKeyId: process.env.LMS_VIDEO_S3_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.LMS_VIDEO_S3_SECRET_ACCESS_KEY || '',
  },
});

interface Attribution {
  batchId: string;
  name: string;
  startTime: string | null;
  duration: number;
  meetingId: string;
  via: string;
}

export async function GET(req: NextRequest) {
  try {
    if (
      !S3_BUCKET ||
      !process.env.LMS_VIDEO_S3_ACCESS_KEY_ID ||
      !process.env.LMS_VIDEO_S3_SECRET_ACCESS_KEY
    ) {
      return NextResponse.json(
        { success: false, error: 'Recording storage (S3) is not configured' },
        { status: 500 }
      );
    }

    const commit = new URL(req.url).searchParams.get('commit') === '1';

    await connectMongo();

    // 1. List every recordId folder under bbb-recordings/ in S3.
    const recordIds: string[] = [];
    let continuationToken: string | undefined;
    do {
      const out = await s3Client.send(
        new ListObjectsV2Command({
          Bucket: S3_BUCKET,
          Prefix: S3_PREFIX,
          Delimiter: '/',
          ContinuationToken: continuationToken,
        })
      );
      for (const cp of out.CommonPrefixes || []) {
        // cp.Prefix looks like "bbb-recordings/<recordId>/"
        const rid = (cp.Prefix || '').slice(S3_PREFIX.length).replace(/\/$/, '');
        if (rid) recordIds.push(rid);
      }
      continuationToken = out.IsTruncated ? out.NextContinuationToken : undefined;
    } while (continuationToken);

    // 2. Build attribution index from ModuleClass.recordings[].bbbRecordId.
    const byRecordId = new Map<string, Attribution>();
    const moduleClasses = await ModuleClass.find({
      'recordings.bbbRecordId': { $ne: null },
    })
      .select('batchId moduleTitle scheduledDate bbbMeetingId recordings')
      .lean();

    for (const mc of moduleClasses as any[]) {
      const batchId = mc.batchId ? String(mc.batchId) : null;
      if (!batchId) continue;
      for (const rec of mc.recordings || []) {
        if (!rec?.bbbRecordId) continue;
        byRecordId.set(String(rec.bbbRecordId), {
          batchId,
          name: rec.title || mc.moduleTitle || '',
          startTime: mc.scheduledDate ? String(new Date(mc.scheduledDate).getTime()) : null,
          duration: rec.duration || 0,
          meetingId: mc.bbbMeetingId || '',
          via: 'moduleClass.bbbRecordId',
        });
      }
    }

    // Existing snapshots — already recoverable, don't touch.
    const existing = new Set<string>(
      (await ArchivedRecording.find({ recordId: { $in: recordIds } }).select('recordId').lean())
        .map((d: any) => String(d.recordId))
    );

    // Batch names for the report.
    const batchDocs = await Batch.find({}).select('batchName').lean();
    const batchName = new Map<string, string>(
      (batchDocs as any[]).map((b) => [String(b._id), b.batchName])
    );

    const attributed: any[] = [];
    const alreadyArchived: string[] = [];
    const unattributed: any[] = [];

    for (const recordId of recordIds) {
      if (existing.has(recordId)) {
        alreadyArchived.push(recordId);
        continue;
      }

      let attr: Attribution | null = byRecordId.get(recordId) || null;

      // Confirm the actual video exists and read any S3 metadata.
      let fileSize = 0;
      let metaMeetingId = '';
      try {
        const head = await s3Client.send(
          new HeadObjectCommand({
            Bucket: S3_BUCKET,
            Key: `${S3_PREFIX}${recordId}/recording.mp4`,
          })
        );
        fileSize = head.ContentLength || 0;
        const meta = head.Metadata || {};
        metaMeetingId = meta.meetingid || meta.meetingId || '';

        // Fallback attribution via S3 metadata the worker may have set.
        if (!attr) {
          const metaBatchId = meta.batchid || meta.batchId || '';
          if (metaBatchId && batchName.has(metaBatchId)) {
            attr = {
              batchId: metaBatchId,
              name: meta.name || meta.title || '',
              startTime: null,
              duration: 0,
              meetingId: metaMeetingId,
              via: 's3-metadata.batchid',
            };
          }
        }
      } catch {
        // No recording.mp4 in this folder — skip it entirely.
        unattributed.push({ recordId, reason: 'no recording.mp4 in S3 folder' });
        continue;
      }

      if (!attr) {
        unattributed.push({
          recordId,
          fileSizeMB: Math.round(fileSize / 1024 / 1024),
          metaMeetingId: metaMeetingId || null,
          reason: 'could not map recordId to a batch',
        });
        continue;
      }

      attributed.push({
        recordId,
        batchId: attr.batchId,
        batchName: batchName.get(attr.batchId) || 'Unknown',
        name: attr.name,
        startTime: attr.startTime,
        fileSizeMB: Math.round(fileSize / 1024 / 1024),
        via: attr.via,
        _size: fileSize,
        _meetingId: attr.meetingId || metaMeetingId,
        _duration: attr.duration,
      });
    }

    // 3. Write snapshots when committing.
    let written = 0;
    if (commit && attributed.length) {
      const ops = attributed.map((a) => ({
        updateOne: {
          filter: { recordId: a.recordId },
          update: {
            $set: {
              recordId: a.recordId,
              meetingId: a._meetingId || '',
              batchId: a.batchId,
              name: a.name || '',
              published: true, // recovered recordings are shown to students
              startTime: a.startTime,
              endTime: a.startTime,
              duration: a._duration || 0,
              size: a._size ? String(a._size) : null,
              participants: '0',
              lastSeenAt: new Date(),
            },
          },
          upsert: true,
        },
      }));
      const result = await ArchivedRecording.bulkWrite(ops, { ordered: false });
      written = (result.upsertedCount || 0) + (result.modifiedCount || 0);
    }

    // Strip internal fields from the response.
    const cleanAttributed = attributed.map(({ _size, _meetingId, _duration, ...rest }) => rest);

    return NextResponse.json({
      success: true,
      mode: commit ? 'commit' : 'dry-run',
      s3Bucket: S3_BUCKET,
      totalS3Recordings: recordIds.length,
      summary: {
        attributable: attributed.length,
        alreadyArchived: alreadyArchived.length,
        unattributed: unattributed.length,
        written,
      },
      note: commit
        ? `Wrote ${written} recording(s). They now appear under their batch, played from S3.`
        : 'Dry run — add ?commit=1 to the URL to write these as recoverable recordings.',
      attributed: cleanAttributed,
      alreadyArchived,
      unattributed,
    });
  } catch (error: any) {
    console.error('S3 recovery error:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Recovery failed' },
      { status: 500 }
    );
  }
}

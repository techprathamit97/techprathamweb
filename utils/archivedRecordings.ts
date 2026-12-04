const ArchivedRecording = require('@/models/ArchivedRecording');

/**
 * Persistence for BBB recordings so they survive deletion from the BBB publish
 * directory and can still be listed + played from their S3 backup.
 *
 *  - `upsertArchivedRecordings` snapshots the recordings BBB currently returns.
 *  - `getArchivedRecordingsNotIn` returns the snapshots BBB no longer returns,
 *    normalized into the same shape the recording UIs expect, so they slot back
 *    into each batch's day-wise series. These are flagged `source: 's3-archive'`
 *    with `videoUrl: null`, so the Play handler falls back to the S3 copy and
 *    Download uses the S3 route (bbb-recordings/<recordId>/recording.mp4).
 */

function formatSize(sizeStr: string | null): string {
  const bytes = sizeStr ? parseInt(sizeStr) : NaN;
  if (!bytes || Number.isNaN(bytes)) return 'Unknown';
  if (bytes > 1024 * 1024) return `${Math.round(bytes / 1024 / 1024)} MB`;
  if (bytes > 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function formatDuration(sec: number): string {
  const total = sec || 0;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

function formatDate(startTime: string | null): string {
  if (!startTime || !/^\d+$/.test(startTime)) return 'Unknown';
  return new Date(parseInt(startTime)).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Upserts a snapshot of each live BBB recording. `recordIdToBatchId` maps a
 * recordId to the batch it was attributed to (null/absent for unmatched ones).
 */
export async function upsertArchivedRecordings(
  recordings: any[],
  recordIdToBatchId: Map<string, string>
): Promise<void> {
  if (!recordings?.length) return;

  const now = new Date();
  const ops = recordings
    .filter((r) => r.recordId && r.recordId !== 'Unknown')
    .map((r) => ({
      updateOne: {
        filter: { recordId: r.recordId },
        update: {
          $set: {
            recordId: r.recordId,
            meetingId: r.meetingId || '',
            batchId: recordIdToBatchId.get(r.recordId) || null,
            name: r.name || '',
            published: Boolean(r.published && r.state === 'published'),
            startTime: r.startTime || null,
            endTime: r.endTime || null,
            duration: r.duration || 0,
            size: r.size || null,
            participants: r.participants || '0',
            lastSeenAt: now,
          },
        },
        upsert: true,
      },
    }));

  if (ops.length) {
    await ArchivedRecording.bulkWrite(ops, { ordered: false });
  }
}

/**
 * Returns a map of batchId -> normalized archived recordings for recordings BBB
 * no longer returns (i.e. deleted from the publish directory) but whose batch
 * attribution we previously captured.
 */
export async function getArchivedRecordingsNotIn(
  liveRecordIds: string[],
  batchIds: string[],
  opts: { publishedOnly?: boolean } = {}
): Promise<Map<string, any[]>> {
  const map = new Map<string, any[]>();
  if (!batchIds.length) return map;

  const query: any = {
    batchId: { $in: batchIds },
    recordId: { $nin: liveRecordIds },
  };
  // Students only ever see recordings that were published on BBB.
  if (opts.publishedOnly) query.published = true;

  const docs = await ArchivedRecording.find(query).lean();

  for (const doc of docs as any[]) {
    const normalized = {
      recordId: doc.recordId,
      meetingId: doc.meetingId || 'Unknown',
      name: doc.name || 'Unnamed Recording',
      description: '',
      published: false,
      state: 'archived',
      // No BBB playback — the Play handler falls back to the S3 copy.
      videoUrl: null,
      previewUrl: null,
      startTime: doc.startTime || null,
      endTime: doc.endTime || null,
      duration: doc.duration || 0,
      durationText: formatDuration(doc.duration || 0),
      dateText: formatDate(doc.startTime || null),
      participants: doc.participants || '0',
      participantDetails: [],
      size: doc.size || null,
      sizeText: formatSize(doc.size || null),
      // Served from the S3 backup, so download/play remain available.
      canDownload: true,
      source: 's3-archive' as const,
      status: 'Archived (S3 backup)',
    };

    const key = String(doc.batchId);
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(normalized);
  }

  return map;
}

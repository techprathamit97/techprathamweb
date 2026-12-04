const mongoose = require('mongoose');

/**
 * A snapshot of a BigBlueButton recording, kept so the recording can still be
 * listed and played from its AWS S3 backup after it has been deleted from the
 * BBB publish directory (BBB stops returning deleted recordings from
 * getRecordings, which would otherwise make them vanish from the LMS entirely).
 *
 * These rows are upserted every time the recordings list is built from BBB, so
 * the metadata (batch attribution, name, times, size) always reflects the last
 * time BBB knew about the recording. The actual video is NOT stored here — it
 * lives in S3 at bbb-recordings/<recordId>/recording.mp4, written by the BBB
 * worker, and is served through the existing download/play route.
 *
 * `batchId` may be null for recordings that could not be attributed to a batch
 * (they are only surfaced in the unmatched bucket while still live on BBB).
 */
const archivedRecordingSchema = new mongoose.Schema(
  {
    // BBB recordID — the stable identity and the S3 folder name.
    recordId: { type: String, required: true, unique: true, index: true },
    meetingId: { type: String, default: '' },

    batchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Batch', default: null, index: true },

    name: { type: String, default: '' },

    // Whether the recording was published on BBB at snapshot time. Students are
    // only shown archived recordings that were published; admins see all.
    published: { type: Boolean, default: false },

    // BBB reports these as epoch-millisecond strings; stored as-is so the same
    // date/duration/sort logic the live list uses applies unchanged.
    startTime: { type: String, default: null },
    endTime: { type: String, default: null },
    duration: { type: Number, default: 0 }, // seconds
    size: { type: String, default: null },  // bytes, as a string
    participants: { type: String, default: '0' },

    // When BBB last returned this recording. Lets us tell live rows (recently
    // seen) from ones BBB has since dropped.
    lastSeenAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

module.exports =
  mongoose.models.ArchivedRecording ||
  mongoose.model('ArchivedRecording', archivedRecordingSchema);

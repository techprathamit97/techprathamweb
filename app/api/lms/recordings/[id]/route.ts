import { NextRequest, NextResponse } from 'next/server';
import { getRecordings, publishRecording, deleteRecording } from '@/lib/bigbluebutton';
import {
  S3Client,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { connectMongo } from '@/utils/mongodb';

const S3_BUCKET = process.env.LMS_VIDEO_S3_BUCKET || '';
const S3_REGION = process.env.LMS_VIDEO_S3_REGION || 'ap-south-1';

const s3Client = new S3Client({
  region: S3_REGION,
  credentials: {
    accessKeyId: process.env.LMS_VIDEO_S3_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.LMS_VIDEO_S3_SECRET_ACCESS_KEY || '',
  },
});

/**
 * Deletes every S3 object under bbb-recordings/<recordId>/ (the worker writes
 * recording.mp4 there, but we remove the whole folder to be thorough). Returns
 * how many objects were removed. Best-effort: never throws.
 */
async function deleteBbbRecordingFromS3(recordId: string): Promise<number> {
  if (!S3_BUCKET) return 0;
  const prefix = `bbb-recordings/${recordId}/`;
  let removed = 0;
  try {
    let continuationToken: string | undefined;
    do {
      const listed = await s3Client.send(
        new ListObjectsV2Command({
          Bucket: S3_BUCKET,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        })
      );
      const keys = (listed.Contents || [])
        .map((o) => o.Key)
        .filter((k): k is string => Boolean(k));

      if (keys.length > 0) {
        await s3Client.send(
          new DeleteObjectsCommand({
            Bucket: S3_BUCKET,
            Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
          })
        );
        removed += keys.length;
      }
      continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined;
    } while (continuationToken);
  } catch (listErr) {
    // Listing/bulk delete can fail if the bucket policy only allows single-object
    // deletes. Fall back to deleting the known recording.mp4 object directly.
    console.warn('S3 folder delete failed, trying single-object delete:', recordId);
    try {
      await s3Client.send(
        new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: `${prefix}recording.mp4` })
      );
      removed += 1;
    } catch (objErr) {
      console.warn('S3 single-object delete also failed (continuing):', recordId);
    }
  }
  return removed;
}

// GET /api/lms/recordings/[id] - Get recording details
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;

    const { searchParams } = new URL(req.url);
    const userId = searchParams.get('userId');
    const userType = searchParams.get('userType'); // 'student', 'trainer', 'admin'

    // Check if BigBlueButton is configured
    const bbbServerUrl = process.env.BIGBLUEBUTTON_SERVER_URL;
    const bbbApiSecret = process.env.BIGBLUEBUTTON_API_SECRET;

    if (!bbbServerUrl || !bbbApiSecret) {
      return NextResponse.json(
        { error: 'Recording system not configured' },
        { status: 503 }
      );
    }

    // Get all recordings and find the one with matching ID
    const result = await getRecordings();

    if (!result.success) {
      throw new Error('Failed to fetch recordings from BigBlueButton');
    }

    const recording = result.recordings.find((r: any) => r.recordID === id);

    if (!recording) {
      return NextResponse.json(
        { error: 'Recording not found' },
        { status: 404 }
      );
    }

    // Check if recording is published (access control for students)
    if (recording.published !== 'true' && userType !== 'admin') {
      return NextResponse.json(
        { error: 'Recording not available' },
        { status: 403 }
      );
    }

    return NextResponse.json({
      success: true,
      data: {
        _id: recording.recordID,
        title: recording.name || 'Live Class',
        description: '',
        courseId: null,
        batchId: null,
        batchName: 'Live Class',
        sessionNumber: null,
        scheduledStart: recording.startTime ? new Date(parseInt(recording.startTime)).toISOString() : null,
        actualStart: recording.startTime ? new Date(parseInt(recording.startTime)).toISOString() : null,
        actualEnd: recording.endTime ? new Date(parseInt(recording.endTime)).toISOString() : null,
        duration: recording.duration ? parseInt(recording.duration) : 0,
        platform: 'bigbluebutton',
        recording: {
          enabled: true,
          recordingUrl: recording.playback?.url,
          recordingId: recording.recordID,
          recordingStatus: recording.published === 'true' ? 'ready' : 'not_started'
        },
        hostId: null,
        hostName: 'Instructor',
        accessLevel: userType || 'public',
        classSettings: null,
        createdAt: recording.startTime ? new Date(parseInt(recording.startTime)).toISOString() : new Date().toISOString()
      }
    });
  } catch (error: any) {
    console.error('Get recording error:', error);
    return NextResponse.json(
      { error: 'Failed to fetch recording', message: error.message },
      { status: 500 }
    );
  }
}

// PUT /api/lms/recordings/[id] - Update recording (publish/unpublish/delete)
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const data = await req.json();
    const { action } = data;

    // Check if BigBlueButton is configured
    const bbbServerUrl = process.env.BIGBLUEBUTTON_SERVER_URL;
    const bbbApiSecret = process.env.BIGBLUEBUTTON_API_SECRET;

    if (!bbbServerUrl || !bbbApiSecret) {
      return NextResponse.json(
        { error: 'Recording system not configured' },
        { status: 503 }
      );
    }

    switch (action) {
      case 'publish':
        if (data.publish === undefined) {
          return NextResponse.json({ error: 'publish parameter is required' }, { status: 400 });
        }
        const publishResult = await publishRecording(id, data.publish);
        return NextResponse.json({
          success: publishResult.success,
          message: data.publish ? 'Recording published' : 'Recording unpublished'
        });
      case 'delete':
        const deleteResult = await deleteRecording(id);
        return NextResponse.json({
          success: deleteResult.success,
          message: 'Recording deleted'
        });
      default:
        return NextResponse.json(
          { error: 'Invalid action. Use action=publish or action=delete' },
          { status: 400 }
        );
    }
  } catch (error: any) {
    console.error('Update recording error:', error);
    return NextResponse.json(
      { error: 'Failed to update recording', message: error.message },
      { status: 500 }
    );
  }
}

// DELETE /api/lms/recordings/[id]?scope=s3|both
//
// Removes the AWS S3 backup of a BBB recording and its ArchivedRecording row, so
// an unused recording can finally be freed from storage (the existing PUT
// action=delete only removes the recording from the BBB server and leaves the S3
// copy behind, where it could not be deleted).
//
//   scope=s3   → delete only the S3 backup + the archived snapshot. Use for
//                recordings already removed from BBB (S3 archive entries).
//   scope=both → also delete the recording from the BBB server first, so a live
//                recording is removed everywhere in one action.
//
// Manual (uploaded) recordings are NOT handled here — they are deleted through
// /api/lms/recordings/manual, which owns their own S3 object.
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;

    if (!id || id === 'Unknown') {
      return NextResponse.json(
        { success: false, error: 'A valid recording ID is required' },
        { status: 400 }
      );
    }

    if (id.startsWith('manual-')) {
      return NextResponse.json(
        { success: false, error: 'Manual recordings are deleted via /api/lms/recordings/manual' },
        { status: 400 }
      );
    }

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

    const scope = new URL(req.url).searchParams.get('scope') === 'both' ? 'both' : 's3';

    let bbbDeleted: boolean | null = null;
    let bbbError: string | null = null;

    // scope=both → remove from the BBB server first.
    if (scope === 'both') {
      try {
        await deleteRecording(id);
        bbbDeleted = true;
      } catch (e: any) {
        bbbDeleted = false;
        bbbError = e?.message || 'BBB deletion failed';
        console.warn('BBB deletion failed during delete-both (continuing with S3):', id, bbbError);
      }
    }

    // Remove the S3 backup objects.
    const s3ObjectsRemoved = await deleteBbbRecordingFromS3(id);

    // Remove the archived snapshot so the recording stops being re-listed.
    let archiveRemoved = false;
    try {
      await connectMongo();
      const ArchivedRecording = require('@/models/ArchivedRecording');
      const result = await ArchivedRecording.deleteOne({ recordId: id });
      archiveRemoved = (result?.deletedCount || 0) > 0;
    } catch (dbErr) {
      console.warn('Failed to delete ArchivedRecording row (continuing):', id);
    }

    const message =
      scope === 'both'
        ? bbbDeleted
          ? 'Recording deleted from BBB and S3'
          : `Removed from S3, but BBB deletion failed${bbbError ? `: ${bbbError}` : ''}`
        : 'Recording deleted from S3';

    return NextResponse.json({
      success: true,
      scope,
      message,
      bbbDeleted,
      bbbError,
      s3ObjectsRemoved,
      archiveRemoved,
    });
  } catch (error: any) {
    console.error('Delete recording (S3) error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to delete recording', message: error?.message },
      { status: 500 }
    );
  }
}
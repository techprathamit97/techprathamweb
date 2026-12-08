import React, { useEffect, useState } from 'react';
import LMSLayout from '@/src/lms/common/LMSLayout';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Video,
  Download,
  Trash2,
  Calendar,
  Clock,
  Users,
  HardDrive,
  Search,
  RefreshCw,
  Loader2,
  AlertCircle,
  CheckCircle,
  Play,
  Edit,
  Eye,
  MoreHorizontal,
  Copy
} from 'lucide-react';
import { toast } from 'sonner';

interface BBBRecording {
  recordId: string;
  meetingId: string;
  name: string;
  description?: string;
  published: boolean;
  state: string;
  videoUrl: string | null;
  previewUrl: string | null;
  startTime: string;
  endTime: string;
  duration: number;
  durationText: string;
  dateText: string;
  participants: string;
  participantDetails: ParticipantDetail[];
  size: string;
  sizeText: string;
  canDownload: boolean;
  status: string;
  // Where the recording comes from, used to badge it and choose delete options:
  //  - 'manual'     → uploaded (non-BBB), stored in S3, deleted via manual API
  //  - 's3-archive' → deleted from BBB but kept in the S3 backup
  //  - undefined    → a live BBB recording
  source?: 'manual' | 's3-archive';
}

interface ParticipantDetail {
  name: string;
  email: string;
  studentId: string;
  phone: string;
  joinedAt: string;
  leftAt: string;
  duration: string;
  status: string;
  isPlaceholder?: boolean;
  note?: string;
}

interface BatchInfo {
  _id: string;
  batchName: string;
  batchCode: string;
  courseName: string;
  studentCount: number;
  timing?: string;
  recordings: BBBRecording[];
}

// Shared styles for the per-recording overflow (•••) menu items.
const MENU_ITEM =
  'w-full flex items-center gap-2 px-3 py-2 text-sm text-gray-700 hover:bg-gray-100 text-left';
const MENU_ITEM_DANGER =
  'w-full flex items-center gap-2 px-3 py-2 text-sm text-red-600 hover:bg-red-50 text-left';

const LMSRecordingsManagement = () => {
  const [isLoading, setIsLoading] = useState(true);
  const [selectedBatch, setSelectedBatch] = useState<string>('all');
  const [batches, setBatches] = useState<BatchInfo[]>([]);
  const [allRecordings, setAllRecordings] = useState<BBBRecording[]>([]);
  const [filteredRecordings, setFilteredRecordings] = useState<BBBRecording[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [deletingRecording, setDeletingRecording] = useState<string | null>(null);

  // Delete confirmation: admin must type the recording's batch name to confirm,
  // so a recording is never deleted from the wrong batch by mistake.
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');
  // What a confirmed delete removes:
  //  - 'bbb'    → BBB server only (keeps the S3 backup; becomes an S3 archive)
  //  - 'both'   → BBB server AND the S3 backup (permanent)
  //  - 's3'     → the S3 backup only (for recordings already gone from BBB)
  //  - 'manual' → an uploaded recording and its S3 file
  const [deleteScope, setDeleteScope] = useState<'bbb' | 'both' | 's3' | 'manual'>('bbb');

  // Which recording's overflow (•••) menu is currently open (by recordId).
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  // Open the delete modal for a recording with the given scope.
  const openDelete = (recording: any, scope: 'bbb' | 'both' | 's3' | 'manual') => {
    setDeleteTarget(recording);
    setDeleteScope(scope);
    setDeleteConfirmInput('');
  };

  // Copy a recording's meeting ID to the clipboard.
  const handleCopyMeetingId = async (recording: any) => {
    const meetingId = recording?.meetingId || '';
    if (!meetingId) {
      toast.error('No meeting ID for this recording');
      return;
    }
    try {
      await navigator.clipboard.writeText(meetingId);
      toast.success('Meeting ID copied');
    } catch {
      toast.error('Could not copy meeting ID');
    }
  };

  // Rename recording state
  const [renameTarget, setRenameTarget] = useState<any | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [descriptionInput, setDescriptionInput] = useState('');
  const [renaming, setRenaming] = useState(false);

  // Participant details modal state
  const [participantModalOpen, setParticipantModalOpen] = useState(false);
  const [selectedRecording, setSelectedRecording] = useState<BBBRecording | null>(null);
  const [loadingParticipants, setLoadingParticipants] = useState(false);

  // Render the list in pages so a large list doesn't render all at once.
  const PAGE_SIZE = 20;
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  // Manual (non-BBB) recording upload state
  const [showUpload, setShowUpload] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadForm, setUploadForm] = useState({
    batchId: '',
    title: '',
    classDate: '',
    durationMin: '',
    platform: 'other',
    file: null as File | null,
  });
  // Handle show participant details
  const handleShowParticipants = async (recording: BBBRecording) => {
   

    setSelectedRecording(recording);
    setParticipantModalOpen(true);

    // If we don't have participant details already, fetch them
    if (!recording.participantDetails || recording.participantDetails.length === 0) {
      const batchId = (recording as any).batchInfo?.batchId;
      if (batchId) {
        setLoadingParticipants(true);
        try {
          const qs = `batchId=${encodeURIComponent(batchId)}&meetingId=${encodeURIComponent(recording.meetingId)}`;

          const applyParticipants = (participants: ParticipantDetail[]) => {
            // Cache on the list item so reopening the modal is instant.
            setAllRecordings(prev => prev.map(r =>
              r.recordId === recording.recordId ? { ...r, participantDetails: participants } : r
            ));
            setSelectedRecording(prev => prev && prev.recordId === recording.recordId ? {
              ...prev,
              participantDetails: participants
            } : prev);
          };

          // 1. Archived BBB Learning Dashboard export (actual attendance).
          try {
            const response = await fetch(`/api/lms/recordings/participants?recordingId=${encodeURIComponent(recording.recordId)}&${qs}`);
            const data = await response.json();
            if (response.ok && data.success && data.participants?.length > 0) {
              applyParticipants(data.participants);
              return;
            }
          } catch {
            // fall through to the live lookup
          }

          // 2. Fallback: BBB analytics / live meeting / class attendance.
          const primaryRes = await fetch(`/api/lms/recordings?participantsFor=${encodeURIComponent(recording.recordId)}&${qs}`);
          const primary = await primaryRes.json();
          if (primaryRes.ok && primary.success && primary.participants?.length > 0) {
            applyParticipants(primary.participants);
          }
        } catch (error) {
          console.error('❌ Failed to fetch participant details:', error);
          toast.error('Failed to load participant details');
        } finally {
          setLoadingParticipants(false);
        }
      }
    }
  };

  // Fetch all recordings from all batches
  const fetchAllRecordings = async () => {
    try {
      setIsLoading(true);
     
      
      const res = await fetch('/api/lms/recordings');
      const data = await res.json();
      
      if (res.ok && data.success) {
        setBatches(data.batches || []);
        
        // Collect all recordings from all batches
        const allRecs: BBBRecording[] = [];
        data.batches?.forEach((batch: BatchInfo) => {
          batch.recordings?.forEach((recording: BBBRecording) => {
            const enhancedRecording = {
              ...recording,
              batchInfo: {
                batchId: batch._id,
                batchName: batch.batchName,
                courseName: batch.courseName
              }
            } as any;
            
        
            
            allRecs.push(enhancedRecording);
          });
        });
        
        setAllRecordings(allRecs);
        setFilteredRecordings(allRecs);
        
      
        toast.success(`Loaded ${allRecs.length} recordings from ${data.batches?.length || 0} batches`);
      } else {
        throw new Error(data.error || 'Failed to fetch recordings');
      }
    } catch (error: any) {
      console.error('❌ Failed to fetch recordings:', error);
      toast.error('Failed to load recordings: ' + error.message);
    } finally {
      setIsLoading(false);
    }
  };

  // Upload a manual (non-BBB) recording: presign → PUT to S3 → save metadata.
  const handleUploadRecording = async () => {
    const { batchId, title, classDate, durationMin, platform, file } = uploadForm;
    if (!batchId || !title.trim() || !classDate || !file) {
      toast.error('Batch, title, class date and a video file are required');
      return;
    }
    if (!file.type.startsWith('video/')) {
      toast.error('Please select a video file');
      return;
    }

    // The datetime-local value ("2026-09-14T12:30") is wall-clock with no zone.
    // The admin picks this in IST, so anchor it to IST (+05:30) as an explicit
    // ISO instant. Stored/displayed back in IST, it shows the exact time picked
    // regardless of server timezone.
    const classDateIST = `${classDate}:00+05:30`;

    const durationSec = durationMin && !Number.isNaN(parseInt(durationMin))
      ? Math.max(0, parseInt(durationMin)) * 60
      : 0;

    setUploading(true);
    setUploadProgress(0);
    try {
      // 1. Get a presigned PUT URL
      const presignRes = await fetch('/api/lms/recordings/manual/presign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchId, fileName: file.name, contentType: file.type }),
      });
      const presign = await presignRes.json();
      if (!presignRes.ok || !presign.success) {
        throw new Error(presign.error || 'Failed to prepare upload');
      }

      // 2. Upload the file directly to S3 with progress (XHR for progress events).
      //    Content-Type is intentionally NOT set: the presigned URL does not
      //    sign it, so setting it here is unnecessary and avoids any header
      //    mismatch. This isolates a 403 to IAM/CORS on the bucket.
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('PUT', presign.uploadUrl, true);
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) {
            setUploadProgress(Math.round((e.loaded / e.total) * 100));
          }
        };
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve();
          } else {
            // Surface S3's actual error (XML) so the real cause is visible.
            const body = xhr.responseText || '';
            const codeMatch = body.match(/<Code>(.*?)<\/Code>/);
            const msgMatch = body.match(/<Message>(.*?)<\/Message>/);
            const s3Code = codeMatch ? codeMatch[1] : 'Unknown';
            const s3Msg = msgMatch ? msgMatch[1] : '';
            console.error('S3 PUT failed:', xhr.status, s3Code, s3Msg, body);
            reject(new Error(`S3 upload failed (${xhr.status}) ${s3Code}: ${s3Msg}`));
          }
        };
        xhr.onerror = () => reject(new Error('Network error during upload (likely CORS — check bucket CORS config)'));
        xhr.send(file);
      });

      // 3. Save metadata
      const saveRes = await fetch('/api/lms/recordings/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batchId,
          title: title.trim(),
          classDate: classDateIST,
          durationSec,
          platform,
          s3Key: presign.s3Key,
          fileSize: file.size,
        }),
      });
      const saved = await saveRes.json();
      if (!saveRes.ok || !saved.success) {
        throw new Error(saved.error || 'Failed to save recording');
      }

      toast.success('Recording uploaded successfully');
      setShowUpload(false);
      setUploadForm({ batchId: '', title: '', classDate: '', durationMin: '', platform: 'other', file: null });
      fetchAllRecordings();
    } catch (err: any) {
      console.error('Upload error:', err);
      toast.error(err.message || 'Upload failed');
    } finally {
      setUploading(false);
      setUploadProgress(0);
    }
  };

  // Filter recordings based on batch, search, and status
  const filterRecordings = () => {
    let filtered = [...allRecordings];
    
    // Filter by batch
    if (selectedBatch !== 'all') {
      filtered = filtered.filter((rec: any) => rec.batchInfo?.batchId === selectedBatch);
    }
    
    // Filter by search term
    if (searchTerm) {
      const searchLower = searchTerm.toLowerCase();
      filtered = filtered.filter((rec: any) => 
        rec.name?.toLowerCase().includes(searchLower) ||
        rec.batchInfo?.batchName?.toLowerCase().includes(searchLower) ||
        rec.batchInfo?.courseName?.toLowerCase().includes(searchLower) ||
        rec.meetingId?.toLowerCase().includes(searchLower)
      );
    }
    
    // Filter by status
    if (filterStatus !== 'all') {
      filtered = filtered.filter((rec: BBBRecording) => {
        if (filterStatus === 'published') return rec.published && rec.state === 'published';
        if (filterStatus === 'processing') return !rec.published || rec.state !== 'published';
        if (filterStatus === 'downloadable') return rec.canDownload;
        return true;
      });
    }
    
    setFilteredRecordings(filtered);
  };

  useEffect(() => {
    fetchAllRecordings();
  }, []);

  useEffect(() => {
    filterRecordings();
  }, [selectedBatch, searchTerm, filterStatus, allRecordings]);

  // Start from the first page whenever the filters change.
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [selectedBatch, searchTerm, filterStatus]);
  // Handle recording deletion
  // Confirmed delete. Called only after the admin types the exact batch name.
  const handleDeleteRecording = async () => {
    if (!deleteTarget) return;

    const recordId: string = deleteTarget.recordId;
    const recordingName: string = deleteTarget.name;
    const expectedBatchName: string = deleteTarget.batchInfo?.batchName || '';

    // Safety check: typed batch name must exactly match the recording's batch.
    if (deleteConfirmInput.trim() !== expectedBatchName.trim()) {
      toast.error('Batch name does not match. Deletion cancelled.');
      return;
    }

    setDeletingRecording(recordId);

    try {
      let res: Response;

      if (deleteScope === 'manual') {
        // Manual (uploaded) recordings have a `manual-<mongoId>` recordId. They
        // are deleted via the manual API, which also removes the file from S3.
        const manualId = recordId.replace(/^manual-/, '');
        res = await fetch(`/api/lms/recordings/manual?id=${encodeURIComponent(manualId)}`, {
          method: 'DELETE',
        });
      } else if (deleteScope === 's3' || deleteScope === 'both') {
        // Remove the S3 backup (and, for 'both', the BBB server copy too) so an
        // unused recording is finally freed from storage.
        res = await fetch(
          `/api/lms/recordings/${encodeURIComponent(recordId)}?scope=${deleteScope}`,
          { method: 'DELETE' }
        );
      } else {
        // 'bbb' — delete from the BBB server only. The S3 backup is kept, so the
        // recording stays listed as an S3 archive and can still be played.
        res = await fetch(`/api/lms/recordings/${recordId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'delete' }),
        });
      }

      const data = await res.json();

      if (res.ok && data.success) {
        toast.success(
          data.message
            ? `"${recordingName}": ${data.message}`
            : `Recording "${recordingName}" deleted successfully`
        );
        setDeleteTarget(null);
        setDeleteConfirmInput('');
        fetchAllRecordings();
      } else {
        throw new Error(data.error || 'Failed to delete recording');
      }
    } catch (error: any) {
      console.error('❌ Delete recording error:', error);
      toast.error('Failed to delete recording: ' + error.message);
    } finally {
      setDeletingRecording(null);
    }
  };

  // Save a renamed recording title.
  const handleRenameRecording = async () => {
    if (!renameTarget) return;
    const newTitle = renameInput.trim();
    if (!newTitle) {
      toast.error('Title cannot be empty');
      return;
    }
    setRenaming(true);
    try {
      const res = await fetch('/api/lms/recordings/title', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recordId: renameTarget.recordId,
          title: newTitle,
          description: descriptionInput,
          batchId: renameTarget.batchInfo?.batchId,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to rename');

      toast.success('Recording updated');
      setRenameTarget(null);
      setRenameInput('');
      setDescriptionInput('');
      fetchAllRecordings();
    } catch (err: any) {
      toast.error(err.message || 'Failed to rename recording');
    } finally {
      setRenaming(false);
    }
  };

  // Handle recording download.
  // Routes through our own API which fetches the MP4 from the BBB server over
  // HTTP and streams it back with a Content-Disposition: attachment header, so
  // the browser saves a real file instead of opening the BBB playback page.
  const handleDownloadRecording = (recording: BBBRecording) => {
    if (!recording.canDownload) {
      toast.error('This recording is not available for download yet');
      return;
    }
    if (!recording.recordId) {
      toast.error('Recording ID is missing');
      return;
    }

    // Create a proper filename from the recording name
    const recordingName = recording.name || 'Class Recording';
    const sanitizedName = recordingName
      .replace(/[<>:"/\\|?*]/g, '-') // Replace invalid filename characters
      .replace(/\s+/g, '-') // Replace spaces with hyphens
      .replace(/-+/g, '-') // Replace multiple hyphens with single
      .trim();

    // Manual (uploaded) recordings download via the manual download API, which
    // presigns a GetObject for the stored S3 key.
    if (recording.recordId.startsWith('manual-')) {
      const manualId = recording.recordId.replace(/^manual-/, '');
      window.location.href = `/api/lms/recordings/manual/${encodeURIComponent(manualId)}/download`;
      toast.success('Preparing download…');
      return;
    }

    // BBB recordings: the API resolves the combined MP4 on the BBB server.
    // Pass the recording name as a filename parameter
    const downloadUrl = `/api/lms/recordings/${encodeURIComponent(recording.recordId)}/download?filename=${encodeURIComponent(sanitizedName)}`;
    window.location.href = downloadUrl;
    toast.success('Preparing download…');
  };

  // Handle play recording.
  //
  // Priority: play the BBB *published* recording when it is available; only
  // when it is not available, fall back to the AWS S3 copy of the recording.
  //
  //  - Manual (uploaded) recordings: videoUrl is already a presigned S3 URL, so
  //    it is played directly.
  //  - BBB recordings: a published recording is "available" when it is actually
  //    published with a playable videoUrl. If it is not (unpublished / deleted
  //    on the BBB server / still processing), play the S3 MP4 copy the worker
  //    stored at bbb-recordings/<recordId>/recording.mp4 instead.
  const handlePlayRecording = (recording: BBBRecording) => {
    const openPlayer = (url: string) =>
      window.open(url, '_blank', 'width=1200,height=800');

    // Manual uploads are S3-only.
    if (recording.recordId?.startsWith('manual-')) {
      if (!recording.videoUrl) {
        toast.error('No video available for this recording');
        return;
      }
      openPlayer(recording.videoUrl);
      toast.success(`Playing recording: ${recording.name}`);
      return;
    }

    // BBB published recording available → play it.
    const bbbPublishedAvailable =
      recording.published &&
      recording.state === 'published' &&
      Boolean(recording.videoUrl);

    if (bbbPublishedAvailable) {
      openPlayer(recording.videoUrl as string);
      toast.success(`Playing recording: ${recording.name}`);
      return;
    }

    // BBB published recording not available → play the AWS S3 copy inline.
    if (!recording.recordId) {
      toast.error('No video available for this recording');
      return;
    }
    const s3PlayUrl = `/api/lms/recordings/${encodeURIComponent(recording.recordId)}/download?disposition=inline`;
    openPlayer(s3PlayUrl);
    toast.success(`Playing recording from backup: ${recording.name}`);
  };

  // Get status badge component.
  // The badge reflects where the recording comes from:
  //  - Manual upload  → "Manual"
  //  - S3 archive     → "S3 Archived" (deleted from BBB, kept in the S3 backup)
  //  - Live BBB       → "BBB Published" / "Processing" / its raw state
  const getStatusBadge = (recording: BBBRecording) => {
    if (recording.source === 'manual' || recording.recordId?.startsWith('manual-')) {
      return (
        <Badge className="bg-indigo-100 text-indigo-800">
          <Video className="h-3 w-3 mr-1" />
          Manual
        </Badge>
      );
    }

    if (recording.source === 's3-archive' || recording.state === 'archived') {
      return (
        <Badge className="bg-amber-100 text-amber-800">
          <HardDrive className="h-3 w-3 mr-1" />
          S3 Archived
        </Badge>
      );
    }

    if (recording.published && recording.state === 'published') {
      return (
        <Badge className="bg-green-100 text-green-800">
          <CheckCircle className="h-3 w-3 mr-1" />
          BBB Published
        </Badge>
      );
    } else if (recording.state === 'processing') {
      return (
        <Badge className="bg-yellow-100 text-yellow-800">
          <Loader2 className="h-3 w-3 mr-1 animate-spin" />
          Processing
        </Badge>
      );
    } else {
      return (
        <Badge className="bg-gray-100 text-gray-800">
          <AlertCircle className="h-3 w-3 mr-1" />
          {recording.state || 'Unknown'}
        </Badge>
      );
    }
  };
  if (isLoading) {
    return (
      <LMSLayout>
        <div className="p-6 flex items-center justify-center min-h-screen">
          <div className="text-center">
            <Loader2 className="h-8 w-8 animate-spin mx-auto mb-4 text-blue-500" />
            <p className="text-gray-600">Loading recordings...</p>
          </div>
        </div>
      </LMSLayout>
    );
  }

  return (
    <LMSLayout>
      <div className="p-6 space-y-6">
        {/* Header */}
        <div className="bg-gradient-to-r from-purple-600 to-blue-600 rounded-lg p-6 text-white flex items-start justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold flex items-center gap-3">
              <Video className="h-8 w-8" />
              Recordings Management
            </h1>
            <p className="text-purple-100 mt-2">
              Manage BBB recordings and upload recordings from other platforms (Zoom, Meet, etc.)
            </p>
          </div>
          <Button
            onClick={() => setShowUpload(true)}
            className="bg-white text-purple-700 hover:bg-purple-50 flex-shrink-0"
          >
            Upload Recording
          </Button>
        </div>

        {/* Upload Recording Modal */}
        {showUpload && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="bg-white rounded-lg w-full max-w-lg p-6 space-y-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold text-gray-900">Upload Recording</h2>
                <button
                  onClick={() => !uploading && setShowUpload(false)}
                  className="text-gray-400 hover:text-gray-700"
                >
                  ✕
                </button>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Batch *</label>
                <select
                  value={uploadForm.batchId}
                  onChange={(e) => setUploadForm(f => ({ ...f, batchId: e.target.value }))}
                  className="w-full border border-gray-300 rounded-md px-3 py-2 bg-white text-gray-900"
                  disabled={uploading}
                >
                  <option value="" className="text-gray-900">Select a batch</option>
                  {batches.map(b => (
                    <option key={b._id} value={b._id} className="text-gray-900">
                      {b.batchName} {b.courseName ? `— ${b.courseName}` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Title *</label>
                <input
                  type="text"
                  value={uploadForm.title}
                  onChange={(e) => setUploadForm(f => ({ ...f, title: e.target.value }))}
                  className="w-full border border-gray-300 rounded-md px-3 py-2 bg-white text-gray-900"
                  placeholder="e.g. Class 12 - Zoom session"
                  disabled={uploading}
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Class Date &amp; Time *</label>
                  <input
                    type="datetime-local"
                    value={uploadForm.classDate}
                    onChange={(e) => setUploadForm(f => ({ ...f, classDate: e.target.value }))}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 bg-white text-gray-900"
                    disabled={uploading}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Duration (min)</label>
                  <input
                    type="number"
                    min={0}
                    value={uploadForm.durationMin}
                    onChange={(e) => setUploadForm(f => ({ ...f, durationMin: e.target.value }))}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 bg-white text-gray-900"
                    placeholder="e.g. 60"
                    disabled={uploading}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Platform</label>
                  <select
                    value={uploadForm.platform}
                    onChange={(e) => setUploadForm(f => ({ ...f, platform: e.target.value }))}
                    className="w-full border border-gray-300 rounded-md px-3 py-2 bg-white text-gray-900"
                    disabled={uploading}
                  >
                    <option value="zoom" className="text-gray-900">Zoom</option>
                    <option value="meet" className="text-gray-900">Google Meet</option>
                    <option value="other" className="text-gray-900">Other</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Video File *</label>
                <input
                  type="file"
                  accept="video/*"
                  onChange={(e) => setUploadForm(f => ({ ...f, file: e.target.files?.[0] || null }))}
                  className="w-full text-sm"
                  disabled={uploading}
                />
                {uploadForm.file && (
                  <p className="text-xs text-gray-500 mt-1">
                    {uploadForm.file.name} ({Math.round(uploadForm.file.size / 1024 / 1024)} MB)
                  </p>
                )}
              </div>

              {uploading && (
                <div>
                  <div className="w-full bg-gray-200 rounded-full h-2">
                    <div
                      className="bg-purple-600 h-2 rounded-full transition-all"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                  <p className="text-xs text-gray-600 mt-1">Uploading… {uploadProgress}%</p>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" onClick={() => setShowUpload(false)} disabled={uploading}>
                  Cancel
                </Button>
                <Button onClick={handleUploadRecording} disabled={uploading} className="bg-purple-600 hover:bg-purple-700">
                  {uploading ? 'Uploading…' : 'Upload'}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Delete Confirmation Modal — requires typing the exact batch name */}
        {deleteTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="bg-white rounded-lg w-full max-w-md p-6 space-y-4">
              <div className="flex items-center gap-2">
                <Trash2 className="h-5 w-5 text-red-600" />
                <h2 className="text-lg font-semibold text-gray-900">Delete Recording</h2>
              </div>

              <p className="text-sm text-gray-700">
                You are about to delete{' '}
                <span className="font-semibold">&quot;{deleteTarget.name}&quot;</span>.
              </p>

              <div className={`rounded-md p-3 border ${
                deleteScope === 'bbb'
                  ? 'bg-blue-50 border-blue-200'
                  : 'bg-amber-50 border-amber-200'
              }`}>
                <p className={`text-sm ${deleteScope === 'bbb' ? 'text-blue-800' : 'text-amber-800'}`}>
                  {deleteScope === 'bbb' &&
                    'Removes this recording from the BBB server only. The S3 backup is kept, so it will still be listed as an S3 archive and can be played.'}
                  {deleteScope === 'both' &&
                    'Permanently removes this recording from the BBB server AND its S3 backup. This cannot be undone.'}
                  {deleteScope === 's3' &&
                    'Permanently removes this recording from its S3 backup. This cannot be undone.'}
                  {deleteScope === 'manual' &&
                    'Permanently removes this uploaded recording and its file from storage. This cannot be undone.'}
                </p>
              </div>

              <div className="bg-red-50 border border-red-200 rounded-md p-3">
                <p className="text-sm text-red-800">
                  To confirm, type the batch name exactly:
                </p>
                <p className="text-sm font-semibold text-red-900 mt-1">
                  {deleteTarget.batchInfo?.batchName || 'Unknown'}
                </p>
              </div>

              <input
                type="text"
                value={deleteConfirmInput}
                onChange={(e) => setDeleteConfirmInput(e.target.value)}
                placeholder="Enter batch name to confirm"
                className="w-full border border-gray-300 rounded-md px-3 py-2 bg-white text-gray-900"
                autoFocus
              />

              <div className="flex justify-end gap-2 pt-1">
                <Button
                  variant="outline"
                  onClick={() => { setDeleteTarget(null); setDeleteConfirmInput(''); }}
                  disabled={deletingRecording === deleteTarget.recordId}
                >
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  onClick={handleDeleteRecording}
                  disabled={
                    deletingRecording === deleteTarget.recordId ||
                    deleteConfirmInput.trim() !== (deleteTarget.batchInfo?.batchName || '').trim()
                  }
                >
                  {deletingRecording === deleteTarget.recordId ? 'Deleting…' : 'Delete Recording'}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Rename Recording Modal */}
        {renameTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="bg-white rounded-lg w-full max-w-md p-6 space-y-4">
              <div className="flex items-center gap-2">
                <Edit className="h-5 w-5 text-blue-600" />
                <h2 className="text-lg font-semibold text-gray-900">Edit Recording</h2>
              </div>
              <p className="text-sm text-gray-600">
                Batch: <span className="font-medium">{renameTarget.batchInfo?.batchName || 'Unknown'}</span>
              </p>
              <input
                type="text"
                value={renameInput}
                onChange={(e) => setRenameInput(e.target.value)}
                placeholder="Recording title"
                className="w-full border border-gray-300 rounded-md px-3 py-2 bg-white text-gray-900"
                autoFocus
              />
              {renameTarget.autoTitle && (
                <button
                  type="button"
                  className="text-xs text-blue-600 hover:underline"
                  onClick={() => setRenameInput(renameTarget.autoTitle)}
                >
                  Reset to default ({renameTarget.autoTitle})
                </button>
              )}
              <div>
                <label className="text-sm font-medium text-gray-700">Covered topics / Description</label>
                <textarea
                  value={descriptionInput}
                  onChange={(e) => setDescriptionInput(e.target.value)}
                  placeholder="What was covered in this class? (shown to students)"
                  rows={4}
                  className="w-full border border-gray-300 rounded-md px-3 py-2 bg-white text-gray-900 mt-1"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <Button variant="outline" onClick={() => { setRenameTarget(null); setRenameInput(''); setDescriptionInput(''); }} disabled={renaming}>
                  Cancel
                </Button>
                <Button onClick={handleRenameRecording} disabled={renaming || !renameInput.trim()}>
                  {renaming ? 'Saving…' : 'Save'}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Participant Details Modal */}
        {participantModalOpen && selectedRecording && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="bg-white rounded-lg w-full max-w-4xl max-h-[80vh] flex flex-col">
              {/* Modal Header */}
              <div className="flex items-center justify-between p-6 border-b border-gray-200">
                <div className="flex items-center gap-3">
                  <Eye className="h-6 w-6 text-blue-600" />
                  <div>
                    <h2 className="text-xl font-semibold text-gray-900">Participant Details</h2>
                    <p className="text-sm text-gray-600 mt-1">
                      Recording: <span className="font-medium">{selectedRecording.name}</span>
                    </p>
                    <p className="text-xs text-gray-500 mt-1">
                      Meeting ID: {selectedRecording.meetingId} | 
                      Batch: {(selectedRecording as any).batchInfo?.batchName || 'Unknown'}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => {
                    setParticipantModalOpen(false);
                    setSelectedRecording(null);
                  }}
                  className="text-gray-400 hover:text-gray-600 p-2 rounded-full hover:bg-gray-100 transition-colors"
                >
                  <span className="text-xl">×</span>
                </button>
              </div>

              {/* Modal Content */}
              <div className="flex-1 overflow-y-auto p-6">
                {loadingParticipants && !((selectedRecording.participantDetails?.length ?? 0) > 0) ? (
                  <div className="text-center py-12">
                    <Loader2 className="h-8 w-8 animate-spin mx-auto mb-4 text-blue-500" />
                    <p className="text-gray-600">Loading participant details...</p>
                  </div>
                ) : selectedRecording.participantDetails && selectedRecording.participantDetails.length > 0 ? (
                  <div className="space-y-4">
                    {/* Summary */}
                    <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 mb-6">
                      <div className="flex items-center gap-2 mb-2">
                        <Users className="h-5 w-5 text-blue-600" />
                        <span className="font-semibold text-blue-900">
                          Total Participants: {selectedRecording.participantDetails.length}
                        </span>
                        {selectedRecording.participantDetails.some((p: any) => p.isLiveData) && (
                          <Badge className="bg-green-100 text-green-800 text-xs">
                            Live Data
                          </Badge>
                        )}
                      </div>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                        <div>
                          <span className="text-blue-700 font-medium">Present: </span>
                          <span className="text-blue-900">
                            {selectedRecording.participantDetails.filter(p => p.status === 'present').length}
                          </span>
                        </div>
                        <div>
                          <span className="text-blue-700 font-medium">Moderators: </span>
                          <span className="text-blue-900">
                            {selectedRecording.participantDetails.filter((p: any) => p.role === 'MODERATOR').length}
                          </span>
                        </div>
                        <div>
                          <span className="text-blue-700 font-medium">Students: </span>
                          <span className="text-blue-900">
                            {selectedRecording.participantDetails.filter((p: any) => p.role !== 'MODERATOR').length}
                          </span>
                        </div>
                        <div>
                          <span className="text-blue-700 font-medium">Recording Date: </span>
                          <span className="text-blue-900">{selectedRecording.dateText}</span>
                        </div>
                      </div>
                    </div>

                    {/* Participants Table */}
                    <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
                      <div className="bg-gray-50 px-6 py-3 border-b border-gray-200">
                        <h3 className="text-lg font-semibold text-gray-900">Participant List</h3>
                      </div>
                      
                      <div className="overflow-x-auto">
                        <table className="min-w-full divide-y divide-gray-200">
                          <thead className="bg-gray-50">
                            <tr>
                              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                                Student/Role
                              </th>
                              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                                Contact
                              </th>
                              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                                Timing
                              </th>
                              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                                Duration
                              </th>
                              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                                Status
                              </th>
                            </tr>
                          </thead>
                          <tbody className="bg-white divide-y divide-gray-200">
                            {selectedRecording.participantDetails.map((participant, index) => (
                              <tr key={index} className={`hover:bg-gray-50 ${
                                (participant as any).isPlaceholder ? 'bg-yellow-50' : ''
                              }`}>
                                <td className="px-6 py-4 whitespace-nowrap">
                                  <div className="flex items-center">
                                    <div className="flex-shrink-0 h-10 w-10">
                                      <div className={`h-10 w-10 rounded-full flex items-center justify-center ${
                                        (participant as any).isPlaceholder
                                          ? 'bg-yellow-100'
                                          : (participant as any).role === 'MODERATOR' 
                                          ? 'bg-purple-100' 
                                          : 'bg-blue-100'
                                      }`}>
                                        <span className={`text-sm font-medium ${
                                          (participant as any).isPlaceholder
                                            ? 'text-yellow-600'
                                            : (participant as any).role === 'MODERATOR' 
                                            ? 'text-purple-600' 
                                            : 'text-blue-600'
                                        }`}>
                                          {participant.name.charAt(0).toUpperCase()}
                                        </span>
                                      </div>
                                    </div>
                                    <div className="ml-4">
                                      <div className="text-sm font-medium text-gray-900">
                                        {participant.name}
                                        {(participant as any).isPresenter && (
                                          <Badge className="ml-2 bg-yellow-100 text-yellow-800 text-xs">
                                            Presenter
                                          </Badge>
                                        )}
                                        {(participant as any).isPlaceholder && (
                                          <Badge className="ml-2 bg-orange-100 text-orange-800 text-xs">
                                            Estimated
                                          </Badge>
                                        )}
                                      </div>
                                      <div className="text-sm text-gray-500">
                                        {(participant as any).role === 'MODERATOR' ? (
                                          <span className="text-purple-600 font-medium">
                                            {(participant as any).role} | ID: {participant.studentId}
                                          </span>
                                        ) : (
                                          <span>ID: {participant.studentId}</span>
                                        )}
                                        {(participant as any).note && (
                                          <div className="text-xs text-orange-600 mt-1">
                                            {(participant as any).note}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                </td>
                                <td className="px-6 py-4 whitespace-nowrap">
                                  <div className="text-sm text-gray-900">{participant.email}</div>
                                  <div className="text-sm text-gray-500">{participant.phone}</div>
                                </td>
                                <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                                  <div>
                                    <div className="text-green-600">
                                      <strong>Joined:</strong> {participant.joinedAt}
                                    </div>
                                    {participant.leftAt !== 'N/A' && (
                                      <div className="text-red-600">
                                        <strong>Left:</strong> {participant.leftAt}
                                      </div>
                                    )}
                                  </div>
                                </td>
                                <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                                  {participant.duration}
                                </td>
                                <td className="px-6 py-4 whitespace-nowrap">
                                  <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
                                    (participant as any).role === 'MODERATOR'
                                      ? 'bg-purple-100 text-purple-800'
                                      : participant.status === 'present' 
                                      ? 'bg-green-100 text-green-800'
                                      : participant.status === 'late'
                                      ? 'bg-yellow-100 text-yellow-800'
                                      : participant.status === 'left-early'
                                      ? 'bg-orange-100 text-orange-800'
                                      : 'bg-gray-100 text-gray-800'
                                  }`}>
                                    {(participant as any).role === 'MODERATOR' 
                                      ? 'Moderator'
                                      : participant.status.charAt(0).toUpperCase() + participant.status.slice(1).replace('-', ' ')
                                    }
                                  </span>
                                  {(participant as any).isLiveData && (
                                    <Badge className="ml-1 bg-blue-100 text-blue-800 text-xs">
                                      Live
                                    </Badge>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-12">
                    <Users className="h-12 w-12 text-gray-400 mx-auto mb-4" />
                    <h3 className="text-lg font-medium text-gray-900 mb-2">No Participant Details Available</h3>
                    <p className="text-gray-500 mb-4">
                      Detailed participant information is not available for this recording.
                    </p>
                    <div className="text-sm text-gray-600 bg-gray-50 rounded-lg p-4 max-w-md mx-auto">
                      <p><strong>Possible reasons:</strong></p>
                      <ul className="mt-2 list-disc list-inside space-y-1">
                        <li>Recording was created before attendance tracking was enabled</li>
                        <li>This is a manually uploaded recording</li>
                        <li>No students joined this session</li>
                        <li>Attendance data was not properly recorded</li>
                      </ul>
                      
                      {/* Debug Information */}
                      <div className="mt-4 p-3 bg-gray-100 rounded text-xs">
                        <p><strong>Debug Info:</strong></p>
                        <p>Recording ID: {selectedRecording.recordId}</p>
                        <p>Meeting ID: {selectedRecording.meetingId}</p>
                        <p>Batch: {(selectedRecording as any).batchInfo?.batchName}</p>
                        <p>Participants Count: {selectedRecording.participants}</p>
                        
                        <div className="mt-2 p-2 bg-blue-100 rounded">
                          <p className="text-blue-800 font-medium text-sm">💡 Suggestion:</p>
                          <p className="text-blue-700 text-xs mt-1">
                            To show detailed participant information in future recordings, ensure that:
                          </p>
                          <ul className="text-blue-600 text-xs mt-1 list-disc list-inside space-y-0.5">
                            <li>Students join through the LMS (not directly through BBB)</li>
                            <li>Attendance tracking is enabled in class settings</li>
                            <li>Students are properly enrolled in the batch</li>
                          </ul>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Modal Footer */}
              <div className="flex justify-end gap-3 p-6 border-t border-gray-200">
                <Button
                  variant="outline"
                  onClick={() => {
                    setParticipantModalOpen(false);
                    setSelectedRecording(null);
                  }}
                >
                  Close
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Stats Cards */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
          <Card className="bg-gradient-to-br from-blue-500 to-blue-600 text-white">
            <CardContent className="p-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-blue-100 text-sm font-medium">Total Recordings</p>
                  <p className="text-2xl font-bold">{allRecordings.length}</p>
                </div>
                <Video className="h-8 w-8 text-blue-200" />
              </div>
            </CardContent>
          </Card>

          <Card className="bg-gradient-to-br from-green-500 to-green-600 text-white">
            <CardContent className="p-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-green-100 text-sm font-medium">Published</p>
                  <p className="text-2xl font-bold">
                    {allRecordings.filter(r => r.published && r.state === 'published').length}
                  </p>
                </div>
                <CheckCircle className="h-8 w-8 text-green-200" />
              </div>
            </CardContent>
          </Card>

          <Card className="bg-gradient-to-br from-yellow-500 to-yellow-600 text-white">
            <CardContent className="p-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-yellow-100 text-sm font-medium">Processing</p>
                  <p className="text-2xl font-bold">
                    {allRecordings.filter(r => !r.published || r.state !== 'published').length}
                  </p>
                </div>
                <Loader2 className="h-8 w-8 text-yellow-200" />
              </div>
            </CardContent>
          </Card>

          <Card className="bg-gradient-to-br from-purple-500 to-purple-600 text-white">
            <CardContent className="p-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-purple-100 text-sm font-medium">Total Batches</p>
                  <p className="text-2xl font-bold">{batches.length}</p>
                </div>
                <Users className="h-8 w-8 text-purple-200" />
              </div>
            </CardContent>
          </Card>
        </div>
        {/* Filters */}
        <Card>
          <CardContent className="p-6">
            <div className="flex flex-col md:flex-row gap-4">
              {/* Search */}
              <div className="flex-1">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 h-4 w-4" />
                  <input
                    type="text"
                    placeholder="Search recordings, batches, or meeting IDs..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  />
                </div>
              </div>

              {/* Batch Filter */}
              <div className="md:w-64">
                <select
                  value={selectedBatch}
                  onChange={(e) => setSelectedBatch(e.target.value)}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                >
                  <option value="all">All Batches</option>
                  {batches.map((batch) => (
                    <option key={batch._id} value={batch._id}>
                      {batch.batchName} ({batch.recordings.length} recordings)
                    </option>
                  ))}
                </select>
              </div>

              {/* Status Filter */}
              <div className="md:w-48">
                <select
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value)}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                >
                  <option value="all">All Status</option>
                  <option value="published">Published</option>
                  <option value="processing">Processing</option>
                  <option value="downloadable">Downloadable</option>
                </select>
              </div>

              {/* Refresh Button */}
              <Button
                onClick={fetchAllRecordings}
                variant="outline"
                className="flex items-center gap-2"
              >
                <RefreshCw className="h-4 w-4" />
                Refresh
              </Button>
            </div>

            <div className="flex items-center gap-4 mt-4 text-sm text-gray-600">
              <span>Showing {filteredRecordings.length} of {allRecordings.length} recordings</span>
              {selectedBatch !== 'all' && (
                <Badge variant="outline">
                  Batch: {batches.find(b => b._id === selectedBatch)?.batchName}
                </Badge>
              )}
              {filterStatus !== 'all' && (
                <Badge variant="outline">Status: {filterStatus}</Badge>
              )}
            </div>
          </CardContent>
        </Card>
        {/* Recordings List */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Video className="h-5 w-5" />
              Recordings ({filteredRecordings.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            {filteredRecordings.length === 0 ? (
              <div className="text-center py-12">
                <Video className="h-12 w-12 text-gray-400 mx-auto mb-4" />
                <h3 className="text-lg font-medium text-gray-900 mb-2">No Recordings Found</h3>
                <p className="text-gray-500">
                  {allRecordings.length === 0 
                    ? 'No recordings available in the system yet.'
                    : 'No recordings match your current filters. Try adjusting your search criteria.'
                  }
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {filteredRecordings.slice(0, visibleCount).map((recording: any) => (
                  <div
                    key={recording.recordId}
                    className="border border-gray-200 rounded-lg p-4 hover:shadow-md transition-shadow"
                  >
                    <div className="flex items-start justify-between">
                      <div className="flex-1">
                        <div className="flex items-center gap-3 mb-2">
                          <h3 className="text-lg font-semibold text-gray-900">
                            {recording.name}
                          </h3>
                          {getStatusBadge(recording)}
                        </div>
                        {recording.description && (
                          <p className="text-sm text-gray-600 mb-3 whitespace-pre-wrap">
                            <strong className="text-gray-700">Covered topics:</strong> {recording.description}
                          </p>
                        )}

                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-sm text-gray-600 mb-3">
                          <div className="flex items-center gap-2">
                            <Users className="h-4 w-4 text-blue-500" />
                            <span>
                              <strong>Batch:</strong> {recording.batchInfo?.batchName || 'Unknown'}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <Calendar className="h-4 w-4 text-green-500" />
                            <span>
                              <strong>Date:</strong> {recording.dateText}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <Clock className="h-4 w-4 text-orange-500" />
                            <span>
                              <strong>Duration:</strong> {recording.durationText}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <HardDrive className="h-4 w-4 text-purple-500" />
                            <span>
                              <strong>Size:</strong> {recording.sizeText}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-4 text-sm text-gray-600">
                          <span><strong>Course:</strong> {(recording as any).batchInfo?.courseName || 'N/A'}</span>
                          <span className="flex items-center gap-2">
                            <strong>Participants:</strong> 
                            <span>{recording.participants}</span>
                            {parseInt(recording.participants) > 0 && (
                              <button
                                onClick={() => handleShowParticipants(recording)}
                                className="ml-1 p-1 rounded-full hover:bg-gray-100 transition-colors"
                                title="View participant details"
                              >
                                <Eye className="h-4 w-4 text-blue-500 hover:text-blue-700" />
                              </button>
                            )}
                          </span>
                          <span><strong>Meeting ID:</strong> {recording.meetingId}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 ml-4">
                        {/* Play shows when there is a BBB playback URL, or for
                            any BBB recording (even without a URL) so it can fall
                            back to the S3 copy. Manual uploads need a URL. */}
                        {(recording.videoUrl ||
                          (recording.recordId &&
                            recording.recordId !== 'Unknown' &&
                            !recording.recordId.startsWith('manual-'))) && (
                          <Button
                            onClick={() => handlePlayRecording(recording)}
                            size="sm"
                            className="bg-blue-600 hover:bg-blue-700"
                          >
                            <Play className="h-4 w-4 mr-1" />
                            Play
                          </Button>
                        )}
                        
                        {/* Quick inline download; every other action lives in
                            the ••• overflow menu. */}
                        {recording.canDownload && (
                          <button
                            onClick={() => handleDownloadRecording(recording)}
                            className="p-2 rounded-md text-gray-500 hover:text-gray-800 hover:bg-gray-100 transition-colors"
                            title="Download recording"
                          >
                            <Download className="h-4 w-4" />
                          </button>
                        )}

                        {/* Overflow (•••) menu: edit, participants, copy, delete. */}
                        <div className="relative">
                          <button
                            onClick={() =>
                              setOpenMenuId(openMenuId === recording.recordId ? null : recording.recordId)
                            }
                            className="p-2 rounded-md text-gray-500 hover:text-gray-800 hover:bg-gray-100 transition-colors"
                            title="More actions"
                            disabled={deletingRecording === recording.recordId}
                          >
                            {deletingRecording === recording.recordId ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <MoreHorizontal className="h-4 w-4" />
                            )}
                          </button>

                          {openMenuId === recording.recordId && (
                            <>
                              {/* Click-away backdrop closes the menu. */}
                              <div
                                className="fixed inset-0 z-40"
                                onClick={() => setOpenMenuId(null)}
                              />
                              <div className="absolute right-0 top-full mt-1 z-50 w-56 bg-white border border-gray-200 rounded-md shadow-lg py-1">
                                {recording.canDownload && (
                                  <button
                                    className={MENU_ITEM}
                                    onClick={() => { setOpenMenuId(null); handleDownloadRecording(recording); }}
                                  >
                                    <Download className="h-4 w-4" />
                                    Download
                                  </button>
                                )}
                                <button
                                  className={MENU_ITEM}
                                  onClick={() => {
                                    setOpenMenuId(null);
                                    setRenameTarget(recording);
                                    setRenameInput(recording.name || '');
                                    setDescriptionInput(recording.description || '');
                                  }}
                                >
                                  <Edit className="h-4 w-4" />
                                  Edit details
                                </button>
                                <button
                                  className={MENU_ITEM}
                                  onClick={() => { setOpenMenuId(null); handleShowParticipants(recording); }}
                                >
                                  <Eye className="h-4 w-4" />
                                  View participants
                                </button>
                                <button
                                  className={MENU_ITEM}
                                  onClick={() => { setOpenMenuId(null); handleCopyMeetingId(recording); }}
                                >
                                  <Copy className="h-4 w-4" />
                                  Copy meeting ID
                                </button>

                                <div className="my-1 border-t border-gray-100" />

                                {/* Delete options depend on where the recording
                                    lives. Manual + S3-archive recordings have a
                                    single S3-backed copy, so only "Delete
                                    everywhere". A live BBB recording has both a
                                    BBB copy and an S3 backup, so it also offers
                                    "Delete from BBB" (keeps the S3 backup). */}
                                {(recording.source === 'manual' ||
                                  recording.recordId?.startsWith('manual-')) ? (
                                  <button
                                    className={MENU_ITEM_DANGER}
                                    onClick={() => { setOpenMenuId(null); openDelete(recording, 'manual'); }}
                                  >
                                    <Trash2 className="h-4 w-4" />
                                    Delete everywhere
                                  </button>
                                ) : (recording.source === 's3-archive' ||
                                    recording.state === 'archived') ? (
                                  <button
                                    className={MENU_ITEM_DANGER}
                                    onClick={() => { setOpenMenuId(null); openDelete(recording, 's3'); }}
                                  >
                                    <Trash2 className="h-4 w-4" />
                                    Delete everywhere
                                  </button>
                                ) : (
                                  <>
                                    <button
                                      className={MENU_ITEM_DANGER}
                                      onClick={() => { setOpenMenuId(null); openDelete(recording, 'bbb'); }}
                                    >
                                      <Trash2 className="h-4 w-4" />
                                      Delete from BBB
                                    </button>
                                    <button
                                      className={MENU_ITEM_DANGER}
                                      onClick={() => { setOpenMenuId(null); openDelete(recording, 'both'); }}
                                    >
                                      <Trash2 className="h-4 w-4" />
                                      Delete everywhere
                                    </button>
                                  </>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}

                {visibleCount < filteredRecordings.length && (
                  <div className="flex justify-center pt-2">
                    <Button
                      variant="outline"
                      onClick={() => setVisibleCount(c => c + PAGE_SIZE)}
                    >
                      Load more ({filteredRecordings.length - visibleCount} remaining)
                    </Button>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </LMSLayout>
  );
};

export default LMSRecordingsManagement;
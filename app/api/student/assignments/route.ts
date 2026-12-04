import { NextRequest, NextResponse } from 'next/server';
import { connectMongo } from '@/utils/mongodb';
import { withAuth } from '@/lib/auth';
const Student = require('@/models/Student');
const Assignment = require('@/models/Assignment');
const Submission = require('@/models/Submission');
const Batch = require('@/models/Batch');
// Register referenced models so .populate() of these refs doesn't throw.
require('@/models/Course');
require('@/models/Trainer');

async function handleGet(req: NextRequest, authContext: any) {
  try {
    await connectMongo();

    const { searchParams } = new URL(req.url);
    const studentId = searchParams.get('studentId');

    if (!studentId) {
      return NextResponse.json(
        { error: 'Student ID is required' },
        { status: 400 }
      );
    }

    // Verify the authenticated user is the same student or admin
    if (authContext.user.role === 'student' && authContext.user.studentId !== studentId) {
      return NextResponse.json(
        { error: 'You can only access your own assignments' },
        { status: 403 }
      );
    }

    // Find student
    const student = await Student.findOne({ studentId: studentId }).lean();

    if (!student) {
      return NextResponse.json(
        { error: 'Student not found' },
        { status: 404 }
      );
    }

    // Get batches where this student is enrolled
    const batches = await Batch.find({
      studentIds: student._id
    }).lean();

    const batchIds = batches.map((b: any) => b._id);

    if (batchIds.length === 0) {
      return NextResponse.json({
        success: true,
        data: {
          assignments: [],
          stats: {
            total: 0,
            pending: 0,
            submitted: 0,
            graded: 0
          }
        }
      });
    }

    // Get assignments for student's batches
    const assignments = await Assignment.find({
      batchId: { $in: batchIds }
    })
    .populate({ path: 'batchId', populate: { path: 'courseId' } })
    .populate('trainerId')
    .lean();

    // Get student's submissions
    const submissions = await Submission.find({
      studentId: student._id,
      type: 'assignment'
    }).lean();

    // Create a map of assignment submissions
    const submissionMap = new Map();
    submissions.forEach((sub: any) => {
      submissionMap.set(sub.refId.toString(), sub);
    });

    // Format assignments
    const formattedAssignments = assignments.map((assignment: any) => {
      const submission = submissionMap.get(assignment._id.toString());
      const isOverdue = assignment.dueDate && new Date(assignment.dueDate) < new Date();

      return {
        _id: assignment._id,
        title: assignment.title,
        description: assignment.description,
        dueDate: assignment.dueDate,
        maxMarks: assignment.maxMarks || 100,
        attachments: assignment.attachments || [],
        batchId: assignment.batchId._id,
        batchName: assignment.batchId.batchName,
        courseTitle: assignment.batchId.courseId?.title || 'N/A',
        trainerName: assignment.trainerId?.name || 'N/A',
        status: submission ? submission.status : (isOverdue ? 'overdue' : 'available'),
        submission: submission ? {
          _id: submission._id,
          fileUrl: submission.fileUrl,
          fileName: submission.fileName,
          answerText: submission.answerText,
          submittedAt: submission.submittedAt,
          score: submission.score,
          maxMarks: submission.maxMarks,
          feedback: submission.feedback,
          status: submission.status
        } : null,
        createdAt: assignment.createdAt
      };
    });

    // Calculate stats
    const totalAssignments = formattedAssignments.length;
    const pendingAssignments = formattedAssignments.filter((a: any) => a.status === 'available').length;
    const submittedAssignments = formattedAssignments.filter((a: any) => a.status === 'submitted').length;
    const gradedAssignments = formattedAssignments.filter((a: any) => a.status === 'graded').length;

    return NextResponse.json({
      success: true,
      data: {
        assignments: formattedAssignments,
        stats: {
          total: totalAssignments,
          pending: pendingAssignments,
          submitted: submittedAssignments,
          graded: gradedAssignments
        }
      }
    });

  } catch (error: any) {
    console.error('Student assignments API error:', error);
    return NextResponse.json(
      { error: 'Failed to fetch assignments', message: error.message },
      { status: 500 }
    );
  }
}

export const GET = withAuth(handleGet, { roles: ['admin', 'student'] });

// Submit assignment
async function handlePost(req: NextRequest, authContext: any) {
  try {
    await connectMongo();

    const { studentId, assignmentId, fileUrl, fileName, answerText } = await req.json();

    const trimmedText = typeof answerText === 'string' ? answerText.trim() : '';

    if (!studentId || !assignmentId) {
      return NextResponse.json(
        { error: 'Student ID and assignment ID are required' },
        { status: 400 }
      );
    }

    // The student must provide either a text answer or an uploaded file.
    if (!fileUrl && !trimmedText) {
      return NextResponse.json(
        { error: 'Please provide a text answer or upload a file' },
        { status: 400 }
      );
    }

    // Verify the authenticated user is the same student or admin
    if (authContext.user.role === 'student' && authContext.user.studentId !== studentId) {
      return NextResponse.json(
        { error: 'You can only submit assignments for yourself' },
        { status: 403 }
      );
    }

    // Find student
    const student = await Student.findOne({ studentId: studentId });

    if (!student) {
      return NextResponse.json(
        { error: 'Student not found' },
        { status: 404 }
      );
    }

    // Check if assignment exists
    const assignment = await Assignment.findById(assignmentId);

    if (!assignment) {
      return NextResponse.json(
        { error: 'Assignment not found' },
        { status: 404 }
      );
    }

    // Check if student is in the batch
    const batch = await Batch.findOne({
      _id: assignment.batchId,
      studentIds: student._id
    });

    if (!batch) {
      return NextResponse.json(
        { error: 'You are not enrolled in this batch' },
        { status: 403 }
      );
    }

    // Check if already submitted
    const existingSubmission = await Submission.findOne({
      studentId: student._id,
      refId: assignment._id,
      type: 'assignment'
    });

    if (existingSubmission) {
      // Once graded, the submission is locked — no resubmission allowed.
      if (existingSubmission.status === 'graded') {
        return NextResponse.json(
          { error: 'This assignment has already been graded and can no longer be resubmitted' },
          { status: 403 }
        );
      }
      // Update existing submission — store whichever mode was provided and
      // clear the other so a resubmission can switch between text and file.
      existingSubmission.fileUrl = fileUrl || undefined;
      existingSubmission.fileName = fileUrl ? (fileName || 'assignment') : undefined;
      existingSubmission.answerText = trimmedText || undefined;
      existingSubmission.status = 'submitted';
      existingSubmission.submittedAt = new Date();
      await existingSubmission.save();

      return NextResponse.json({
        success: true,
        message: 'Assignment resubmitted successfully',
        submission: existingSubmission
      });
    }

    // Create new submission
    const submission = new Submission({
      type: 'assignment',
      studentId: student._id,
      refId: assignment._id,
      fileUrl: fileUrl || undefined,
      fileName: fileUrl ? (fileName || 'assignment') : undefined,
      answerText: trimmedText || undefined,
      status: 'submitted',
      maxMarks: assignment.maxMarks || 100,
      submittedAt: new Date()
    });

    await submission.save();

    return NextResponse.json({
      success: true,
      message: 'Assignment submitted successfully',
      submission: submission
    }, { status: 201 });

  } catch (error: any) {
    console.error('Submit assignment error:', error);
    return NextResponse.json(
      { error: 'Failed to submit assignment', message: error.message },
      { status: 500 }
    );
  }
}

export const POST = withAuth(handlePost, { roles: ['admin', 'student'] });
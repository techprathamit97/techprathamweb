import { NextRequest, NextResponse } from 'next/server';
import { connectMongo } from '@/utils/mongodb';
import { withAuth } from '@/lib/auth';
const mongoose = require('mongoose');
const Trainer = require('@/models/Trainer');
const Assignment = require('@/models/Assignment');
const Batch = require('@/models/Batch');
// Register referenced models so .populate('courseId') / .populate('studentId')
// don't throw MissingSchemaError (these refs are resolved at query time).
require('@/models/Course');
const Student = require('@/models/Student');
import { notifyBatchStudents, NotificationTemplates } from '@/lib/notificationService';

// Resolve a trainer by Mongo _id (preferred) or by the string `trainerId` code,
// so callers can pass either. Returns the lean doc or null.
async function resolveTrainer(idOrCode: string) {
  let trainer: any = null;
  if (mongoose.Types.ObjectId.isValid(idOrCode)) {
    trainer = await Trainer.findById(idOrCode);
  }
  if (!trainer) {
    trainer = await Trainer.findOne({ trainerId: idOrCode });
  }
  return trainer;
}

// The authenticated trainer may act on this identifier if it is their Mongo _id
// or their trainerId code.
function ownsTrainerId(authContext: any, idOrCode: string): boolean {
  if (authContext?.user?.role !== 'trainer') return true; // admins pass
  return authContext.user._id === idOrCode || authContext.user.trainerId === idOrCode;
}

async function handleGet(req: NextRequest, authContext: any) {
  try {
    await connectMongo();
    
    const { searchParams } = new URL(req.url);
    const trainerId = searchParams.get('trainerId');
    
    if (!trainerId) {
      return NextResponse.json(
        { error: 'Trainer ID is required' },
        { status: 400 }
      );
    }

    // Verify the authenticated user is the same trainer or admin
    if (!ownsTrainerId(authContext, trainerId)) {
      return NextResponse.json(
        { error: 'You can only access your own assignments' },
        { status: 403 }
      );
    }

    // Find trainer by Mongo _id or trainerId code
    const trainer = await resolveTrainer(trainerId);

    if (!trainer) {
      return NextResponse.json(
        { error: 'Trainer not found' },
        { status: 404 }
      );
    }
    
    // Get trainer's batches
    const batches = await Batch.find({ trainerId: trainer._id })
      .populate('courseId')
      .lean();
    
    // Get assignments for trainer's batches
    const assignments = await Assignment.find({
      batchId: { $in: batches.map((b: any) => b._id) }
    })
    .populate({ path: 'batchId', populate: { path: 'courseId' } })
    .populate('trainerId')
    .lean();

    // Get all submissions for these assignments
    const Submission = require('@/models/Submission');
    const assignmentIds = assignments.map((a: any) => a._id);
    const submissions = await Submission.find({
      refId: { $in: assignmentIds },
      type: 'assignment'
    }).populate('studentId').lean();

    // Create a map of submissions by assignment ID
    const submissionsByAssignment = new Map();
    submissions.forEach((sub: any) => {
      const assignmentId = sub.refId.toString();
      if (!submissionsByAssignment.has(assignmentId)) {
        submissionsByAssignment.set(assignmentId, []);
      }
      submissionsByAssignment.get(assignmentId).push(sub);
    });

    const assignmentsData = {
      trainer: {
        trainerId: trainer.trainerId,
        name: trainer.name,
        email: trainer.email
      },
      assignments: assignments.map((assignment: any) => {
        const assignmentSubmissions = submissionsByAssignment.get(assignment._id.toString()) || [];
        return {
          _id: assignment._id,
          title: assignment.title,
          description: assignment.description,
          dueDate: assignment.dueDate,
          maxMarks: assignment.maxMarks || 100,
          batchId: assignment.batchId._id,
          batchName: assignment.batchId.batchName,
          courseTitle: assignment.batchId.courseId?.title || 'N/A',
          status: assignment.dueDate && new Date(assignment.dueDate) > new Date() ? 'active' : 'expired',
          attachments: assignment.attachments || [],
          totalSubmissions: assignmentSubmissions.length,
          pendingSubmissions: (assignment.batchId.studentIds?.length || 0) - assignmentSubmissions.length,
          submissions: assignmentSubmissions.map((sub: any) => ({
            _id: sub._id,
            studentId: sub.studentId?.studentId,
            studentName: sub.studentId?.name,
            submittedAt: sub.submittedAt,
            marks: sub.score,
            maxMarks: sub.maxMarks || assignment.maxMarks || 100,
            feedback: sub.feedback,
            status: sub.status,
            fileUrl: sub.fileUrl,
            fileName: sub.fileName,
            answerText: sub.answerText
          })),
          createdAt: assignment.createdAt
        };
      }),
      batches: batches.map((batch: any) => ({
        _id: batch._id,
        batchName: batch.batchName,
        courseTitle: batch.courseId?.title || 'N/A',
        studentCount: batch.studentIds?.length || 0
      })),
      stats: {
        totalAssignments: assignments.length,
        activeAssignments: assignments.filter((a: any) => new Date(a.dueDate) > new Date()).length,
        expiredAssignments: assignments.filter((a: any) => new Date(a.dueDate) <= new Date()).length,
        totalSubmissions: assignments.reduce((sum: number, a: any) => sum + (a.submissions?.length || 0), 0),
        pendingSubmissions: assignments.reduce((sum: number, a: any) => {
          const batchStudents = batches.find((b: any) => b._id.toString() === a.batchId.toString())?.studentIds?.length || 0;
          return sum + (batchStudents - (a.submissions?.length || 0));
        }, 0)
      }
    };
    
    return NextResponse.json({
      success: true,
      data: assignmentsData
    });
    
  } catch (error: any) {
    console.error('Trainer assignments API error:', error);
    return NextResponse.json(
      { error: 'Failed to fetch assignments data', message: error.message },
      { status: 500 }
    );
  }
}

export const GET = withAuth(handleGet, { roles: ['admin', 'trainer'] });

async function handlePost(req: NextRequest, authContext: any) {
  try {
    await connectMongo();

    const { trainerId, title, description, dueDate, maxMarks, batchId, attachments } = await req.json();

    if (!trainerId || !title || !description || !dueDate || !batchId) {
      return NextResponse.json(
        { error: 'All fields are required' },
        { status: 400 }
      );
    }

    // Verify the authenticated user is the same trainer or admin
    if (!ownsTrainerId(authContext, trainerId)) {
      return NextResponse.json(
        { error: 'You can only create assignments for your own batches' },
        { status: 403 }
      );
    }

    // Find trainer by Mongo _id or trainerId code
    const trainer = await resolveTrainer(trainerId);
    if (!trainer) {
      return NextResponse.json(
        { error: 'Trainer not found' },
        { status: 404 }
      );
    }

    // Verify batch belongs to trainer
    const batch = await Batch.findOne({ _id: batchId, trainerId: trainer._id });
    if (!batch) {
      return NextResponse.json(
        { error: 'Batch not found or not assigned to trainer' },
        { status: 404 }
      );
    }

    // Get course ID from batch
    const courseId = batch.courseId;

    // Create assignment
    const assignment = new Assignment({
      title,
      description,
      dueDate: new Date(dueDate),
      maxMarks: maxMarks || 100,
      batchId: batchId,
      trainerId: trainer._id,
      courseId: courseId,
      attachments: attachments || []
    });

    await assignment.save();

    // Send notification to students in the batch
    const template = NotificationTemplates.assignmentUploaded(assignment.title);
    try {
      await notifyBatchStudents(
        batchId,
        template.title,
        template.message,
        template.type,
        {
          relatedId: assignment._id,
          relatedType: 'Assignment',
          actionUrl: '/student/assignments',
          priority: template.priority
        }
      );
    } catch (notifError) {
      console.error('Error sending assignment notification:', notifError);
    }

    return NextResponse.json({
      success: true,
      message: 'Assignment created successfully',
      assignment: {
        _id: assignment._id,
        title: assignment.title,
        description: assignment.description,
        dueDate: assignment.dueDate,
        maxMarks: assignment.maxMarks,
        batchId: assignment.batchId,
        attachments: assignment.attachments
      }
    });

  } catch (error: any) {
    console.error('Create assignment error:', error);
    return NextResponse.json(
      { error: 'Failed to create assignment', message: error.message },
      { status: 500 }
    );
  }
}

export const POST = withAuth(handlePost, { roles: ['admin', 'trainer'] });

// PUT - Update assignment (e.g., add attachments)
async function handlePut(req: NextRequest, authContext: any) {
  try {
    await connectMongo();

    const { assignmentId, attachments, trainerId } = await req.json();

    if (!assignmentId) {
      return NextResponse.json(
        { error: 'Assignment ID is required' },
        { status: 400 }
      );
    }

    // Verify the authenticated user is the same trainer or admin
    if (!ownsTrainerId(authContext, trainerId)) {
      return NextResponse.json(
        { error: 'You can only update your own assignments' },
        { status: 403 }
      );
    }

    // Find trainer by Mongo _id or trainerId code
    const trainer = await resolveTrainer(trainerId);
    if (!trainer) {
      return NextResponse.json(
        { error: 'Trainer not found' },
        { status: 404 }
      );
    }

    // Find and update assignment
    const assignment = await Assignment.findOneAndUpdate(
      { _id: assignmentId, trainerId: trainer._id },
      { $set: { attachments: attachments || [] } },
      { new: true }
    );

    if (!assignment) {
      return NextResponse.json(
        { error: 'Assignment not found or unauthorized' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Assignment updated successfully',
      assignment: assignment
    });

  } catch (error: any) {
    console.error('Update assignment error:', error);
    return NextResponse.json(
      { error: 'Failed to update assignment', message: error.message },
      { status: 500 }
    );
  }
}

export const PUT = withAuth(handlePut, { roles: ['admin', 'trainer'] });

// PATCH - Grade a student's submission (set score + feedback, lock it as graded)
async function handlePatch(req: NextRequest, authContext: any) {
  try {
    await connectMongo();

    const { trainerId, submissionId, score, feedback } = await req.json();

    if (!trainerId || !submissionId || score === undefined || score === null) {
      return NextResponse.json(
        { error: 'Trainer ID, submission ID and score are required' },
        { status: 400 }
      );
    }

    if (!ownsTrainerId(authContext, trainerId)) {
      return NextResponse.json(
        { error: 'You can only grade submissions for your own assignments' },
        { status: 403 }
      );
    }

    const trainer = await resolveTrainer(trainerId);
    if (!trainer) {
      return NextResponse.json({ error: 'Trainer not found' }, { status: 404 });
    }

    const Submission = require('@/models/Submission');
    const submission = await Submission.findById(submissionId);
    if (!submission || submission.type !== 'assignment') {
      return NextResponse.json({ error: 'Submission not found' }, { status: 404 });
    }

    // The submission's assignment must belong to this trainer.
    const assignment = await Assignment.findById(submission.refId);
    if (!assignment) {
      return NextResponse.json({ error: 'Assignment not found' }, { status: 404 });
    }
    if (assignment.trainerId.toString() !== trainer._id.toString()) {
      return NextResponse.json(
        { error: 'You can only grade submissions for your own assignments' },
        { status: 403 }
      );
    }

    const maxMarks = assignment.maxMarks || submission.maxMarks || 100;
    const numericScore = Number(score);
    if (Number.isNaN(numericScore) || numericScore < 0 || numericScore > maxMarks) {
      return NextResponse.json(
        { error: `Score must be a number between 0 and ${maxMarks}` },
        { status: 400 }
      );
    }

    submission.score = numericScore;
    submission.maxMarks = maxMarks;
    submission.feedback = feedback || '';
    submission.status = 'graded';
    await submission.save();

    // Best-effort notification to the graded student. createNotification keys
    // off the student's `studentId` code, not their Mongo _id.
    try {
      const gradedStudent = await Student.findById(submission.studentId).lean();
      if (gradedStudent?.studentId) {
        const { createNotification } = require('@/lib/notificationService');
        await createNotification({
          studentId: gradedStudent.studentId,
          title: 'Assignment graded',
          message: `Your submission for "${assignment.title}" was graded: ${numericScore}/${maxMarks}`,
          type: 'assignment',
          priority: 'medium',
          relatedId: assignment._id.toString(),
          relatedType: 'Assignment',
          actionUrl: '/student/assignments'
        });
      }
    } catch (notifErr) {
      console.error('Error sending grade notification:', notifErr);
    }

    return NextResponse.json({
      success: true,
      message: 'Submission graded successfully',
      submission: {
        _id: submission._id,
        score: submission.score,
        maxMarks: submission.maxMarks,
        feedback: submission.feedback,
        status: submission.status
      }
    });

  } catch (error: any) {
    console.error('Grade submission error:', error);
    return NextResponse.json(
      { error: 'Failed to grade submission', message: error.message },
      { status: 500 }
    );
  }
}

export const PATCH = withAuth(handlePatch, { roles: ['admin', 'trainer'] });
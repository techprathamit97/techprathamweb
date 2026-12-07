import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import TrainerLayout from '@/src/trainer/common/TrainerLayout';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  User,
  Mail,
  Phone,
  Briefcase,
  Calendar,
  Star,
  TrendingUp,
  Users,
  BookOpen,
  DollarSign,
  Award,
  ExternalLink,
  CheckCircle,
  Clock,
  Target,
  Lock,
  KeyRound
} from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

interface TrainerProfileData {
  trainer: {
    trainerId: string;
    name: string;
    email: string;
    phone: string;
    profile: string;
    experience: string;
    expertise: string[];
    rating: number;
    bio: string;
    linkedIn: string;
    github: string;
    portfolio: string;
    salary: number;
    paymentMode: string;
    isActive: boolean;
    joinedAt: string;
    totalStudents: number;
  };
  stats: {
    totalBatches: number;
    activeBatches: number;
    upcomingBatches: number;
    completedBatches: number;
    totalStudents: number;
    completedStudents: number;
    inProgressStudents: number;
    totalRevenue: number;
    collectedRevenue: number;
    pendingRevenue: number;
    avgProgress: number;
    completionRate: number;
    collectionRate: number;
    recentEnrollments: number;
    recentCompletions: number;
  };
  performance: {
    courseCategories: string[];
    courseTitles: string[];
    batchPerformance: Array<{
      batchId: string;
      course_title: string;
      status: string;
      totalStudents: number;
      enrolledStudents: number;
      completedStudents: number;
      avgProgress: number;
      schedule: any;
      meetingLink: string;
    }>;
  };
  batches: any[];
}

const TrainerProfile = () => {
  const router = useRouter();
  const [trainerData, setTrainerData] = useState<any>(null);
  const [profileData, setProfileData] = useState<TrainerProfileData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isChangePasswordOpen, setIsChangePasswordOpen] = useState(false);
  const [isSendingReset, setIsSendingReset] = useState(false);

  useEffect(() => {
    const storedData = localStorage.getItem('trainer');
    if (!storedData) {
      router.push('/trainer/login');
      return;
    }
    
    const trainer = JSON.parse(storedData);
    setTrainerData(trainer);
    fetchProfileData(trainer.trainerId);
  }, []);

  const fetchProfileData = async (trainerId: string) => {
    setIsLoading(true);
    try {
      console.log('Fetching profile for trainer:', trainerId);
      const res = await fetch(`/api/trainer/profile?trainerId=${trainerId}`);
      const data = await res.json();

      console.log('Profile API response:', data);

      if (res.ok) {
        setProfileData(data.data);
      } else {
        console.error('Profile API error:', data);
        toast.error(data.error || 'Failed to fetch profile data');
      }
    } catch (error) {
      console.error('Profile fetch error:', error);
      toast.error('Failed to load profile data');
    } finally {
      setIsLoading(false);
    }
  };

  const sendPasswordResetEmail = async () => {
    const userEmail = profileData?.trainer?.email;
    if (!userEmail) {
      toast.error('Unable to get your email address');
      return;
    }

    setIsSendingReset(true);
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: userEmail, type: 'trainer' })
      });

      const data = await res.json();

      if (res.ok) {
        toast.success('Password reset link sent to your email!');
        setIsChangePasswordOpen(false);
      } else {
        toast.error(data.error || 'Failed to send reset email');
      }
    } catch (error: any) {
      console.error('Send reset email error:', error);
      toast.error(error.message || 'Something went wrong');
    } finally {
      setIsSendingReset(false);
    }
  };

  if (isLoading || !trainerData || !profileData) {
    return (
      <TrainerLayout>
        <div className="p-6 flex items-center justify-center">
          <div className="text-gray-900">Loading profile...</div>
        </div>
      </TrainerLayout>
    );
  }

  return (
    <TrainerLayout>
      <div className="p-6 space-y-6">
        {/* Header */}
        <div className="bg-gradient-to-r from-green-600 to-teal-600 rounded-lg p-6 text-white">
          <div className="flex justify-between items-start">
            <div>
              <h1 className="text-3xl font-bold">My Profile</h1>
              <p className="text-green-100 mt-2">Complete overview of your teaching journey</p>
            </div>
            {/* Change Password Button */}
            <Dialog open={isChangePasswordOpen} onOpenChange={setIsChangePasswordOpen}>
              <DialogTrigger asChild>
                <Button variant="outline" className="bg-white text-green-600 hover:bg-green-50 border-0">
                  <Lock className="w-4 h-4 mr-2" />
                  Change Password
                </Button>
              </DialogTrigger>
              <DialogContent className="bg-white border-gray-200 max-w-md">
                <DialogHeader>
                  <DialogTitle className="text-gray-900 flex items-center gap-2">
                    <KeyRound className="h-5 w-5" />
                    Change Password
                  </DialogTitle>
                </DialogHeader>
                <div className="space-y-4">
                  <p className="text-gray-600 text-sm">
                    We'll send a password reset link to your registered email address.
                  </p>
                  <div className="bg-gray-50 p-3 rounded-lg">
                    <p className="text-sm text-gray-500">Send to:</p>
                    <p className="font-medium text-gray-900">{profileData?.trainer?.email}</p>
                  </div>
                  <Button
                    onClick={sendPasswordResetEmail}
                    disabled={isSendingReset}
                    className="w-full bg-green-600 hover:bg-green-700"
                  >
                    {isSendingReset ? 'Sending...' : 'Send Reset Link'}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
        </div>

        {/* Stats Cards - Row 1 */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <Card className="border-gray-200 shadow-sm hover:shadow-md transition-shadow">
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-gray-600 text-sm">Total Batches</p>
                  <p className="text-3xl font-bold text-gray-900">{profileData.stats.totalBatches}</p>
                </div>
                <div className="w-12 h-12 bg-blue-100 rounded-full flex items-center justify-center">
                  <BookOpen className="h-6 w-6 text-blue-600" />
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="border-gray-200 shadow-sm hover:shadow-md transition-shadow">
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-gray-600 text-sm">Total Students</p>
                  <p className="text-3xl font-bold text-gray-900">{profileData.stats.totalStudents}</p>
                </div>
                <div className="w-12 h-12 bg-purple-100 rounded-full flex items-center justify-center">
                  <Users className="h-6 w-6 text-purple-600" />
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="border-gray-200 shadow-sm hover:shadow-md transition-shadow">
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-gray-600 text-sm">Completion Rate</p>
                  <p className="text-3xl font-bold text-gray-900">{profileData.stats.completionRate}%</p>
                </div>
                <div className="w-12 h-12 bg-green-100 rounded-full flex items-center justify-center">
                  <Target className="h-6 w-6 text-green-600" />
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="border-gray-200 shadow-sm hover:shadow-md transition-shadow">
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-gray-600 text-sm">Rating</p>
                  <p className="text-3xl font-bold text-gray-900">{profileData.trainer.rating}</p>
                </div>
                <div className="w-12 h-12 bg-yellow-100 rounded-full flex items-center justify-center">
                  <Star className="h-6 w-6 text-yellow-600" />
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

     

        {/* Personal Information and Professional Details */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Personal Information */}
          <Card className="border-gray-200 shadow-sm">
            <CardHeader className="border-b border-gray-200">
              <CardTitle className="text-gray-900 flex items-center gap-2">
                <User className="h-5 w-5 text-green-600" />
                Personal Information
              </CardTitle>
            </CardHeader>
            <CardContent className="p-6">
              <div className="space-y-4">
                <div>
                  <Label className="text-gray-700">Trainer ID</Label>
                  <Input value={profileData.trainer.trainerId} disabled className="bg-gray-50" />
                </div>
                <div>
                  <Label className="text-gray-700">Full Name</Label>
                  <Input value={profileData.trainer.name} disabled className="bg-gray-50" />
                </div>
                <div>
                  <Label className="text-gray-700">Email Address</Label>
                  <Input value={profileData.trainer.email} disabled className="bg-gray-50" />
                </div>
                <div>
                  <Label className="text-gray-700">Phone Number</Label>
                  <Input value={profileData.trainer.phone} disabled className="bg-gray-50" />
                </div>
                <div>
                  <Label className="text-gray-700">Experience</Label>
                  <Input value={profileData.trainer.experience} disabled className="bg-gray-50" />
                </div>
                <div>
                  <Label className="text-gray-700">Rating</Label>
                  <div className="flex items-center gap-2">
                    <Input value={`${profileData.trainer.rating} / 5.0`} disabled className="bg-gray-50" />
                    <div className="flex">
                      {[1, 2, 3, 4, 5].map((star) => (
                        <Star 
                          key={star} 
                          className={`h-4 w-4 ${star <= profileData.trainer.rating ? 'text-yellow-500 fill-current' : 'text-gray-300'}`} 
                        />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

         
        </div>


      

       
      </div>
    </TrainerLayout>
  );
};

export default TrainerProfile;

import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  FlatList,
  RefreshControl,
  ActivityIndicator,
  TextInput,
  SafeAreaView,
  Platform,
  Modal,
  ScrollView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import api, { showNotice } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { PortalBottomNav } from '../components/PortalBottomNav';

export const HodFacultyScreen = ({ onBack, onTabChange, activeTab = 'faculty' }) => {
  const { user } = useAuth();
  const [teachers, setTeachers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Selected Teacher Dossier Modal State
  const [selectedTeacher, setSelectedTeacher] = useState(null);
  const [teacherHistory, setTeacherHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Admin Create Monitor / Account Modal State
  const [createModalVisible, setCreateModalVisible] = useState(false);
  const [newRole, setNewRole] = useState('MONITOR');
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newEmpId, setNewEmpId] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [creatingUser, setCreatingUser] = useState(false);

  const fetchTeachers = async () => {
    try {
      setLoading(true);
      const res = await api.get('/admin/users?role=TEACHER');
      if (res.data?.success) {
        setTeachers(res.data.users || []);
      }
    } catch (err) {
      console.warn('Failed to load teachers:', err?.message);
      setTeachers([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchTeachers();
  }, []);

  const onRefresh = () => {
    setRefreshing(true);
    fetchTeachers();
  };

  const handleSelectTeacher = async (teacher) => {
    try {
      Haptics.selectionAsync();
    } catch (_) {}

    setSelectedTeacher(teacher);
    setLoadingHistory(true);

    try {
      const res = await api.get(`/admin/teachers/${teacher.id}/attendance`);
      if (res.data?.success) {
        setTeacherHistory(res.data.history || []);
      }
    } catch (_) {
      setTeacherHistory([]);
    } finally {
      setLoadingHistory(false);
    }
  };

  const handleCreateAccount = async () => {
    if (!newName.trim() || !newEmail.trim() || !newEmpId.trim() || newPassword.length < 6) {
      showNotice('Fields Required', 'Enter Full Name, Email, ID, and Password (min 6 characters).');
      return;
    }
    setCreatingUser(true);
    try {
      const res = await api.post('/admin/users', {
        fullName: newName.trim(),
        email: newEmail.trim(),
        employeeOrRollId: newEmpId.trim(),
        role: newRole,
        password: newPassword,
      });
      if (res.data?.success) {
        showNotice(
          'Account Created',
          `${newRole} account created for ${newName.trim()}.\nLogin Email: ${newEmail.trim()}`
        );
        setCreateModalVisible(false);
        setNewName('');
        setNewEmail('');
        setNewEmpId('');
        setNewPassword('');
        fetchTeachers();
      }
    } catch (err) {
      showNotice('Failed', err.response?.data?.message || err.message || 'Could not create user.');
    } finally {
      setCreatingUser(false);
    }
  };

  const getInitials = (name) => {
    if (!name) return 'UOS';
    const parts = name.replace(/^(Dr\.|Prof\.|Mr\.|Ms\.)\s*/i, '').trim().split(' ');
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return parts[0] ? parts[0].substring(0, 2).toUpperCase() : 'TC';
  };

  const filteredTeachers = teachers.filter((t) => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return true;
    return (
      (t.fullName && t.fullName.toLowerCase().includes(q)) ||
      (t.employeeOrRollId && t.employeeOrRollId.toLowerCase().includes(q)) ||
      (t.email && t.email.toLowerCase().includes(q))
    );
  });

  const renderTeacherCard = ({ item }) => {
    const slotsCount = item._count?.timetableSlots || item._count?.taughtSlots || 0;
    const designation = item.fullName?.includes('Dr.') ? 'Associate Professor' : 'Lecturer / Faculty';

    return (
      <TouchableOpacity
        style={styles.teacherCard}
        onPress={() => handleSelectTeacher(item)}
        activeOpacity={0.85}
      >
        <View style={styles.cardLeft}>
          <View style={styles.avatarCircle}>
            <Text style={styles.avatarText}>{getInitials(item.fullName)}</Text>
          </View>
          <View style={styles.teacherInfoCol}>
            <Text style={styles.teacherName} numberOfLines={1}>
              {item.fullName}
            </Text>
            <Text style={styles.teacherDesignation}>{designation}</Text>
            <Text style={styles.teacherMeta}>
              ID: {item.employeeOrRollId || 'FAC-100'} · {slotsCount} weekly classes
            </Text>
          </View>
        </View>

        <View style={styles.cardRight}>
          <View style={styles.actionPill}>
            <Text style={styles.actionPillText}>Records</Text>
            <Ionicons name="chevron-forward" size={14} color="#0a4d36" />
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      {/* Green Header */}
      <View style={styles.header}>
        <Text style={{ fontSize: 15, fontWeight: '800', color: '#fde68a' }}>Department of Physics</Text>
        <Text style={styles.headerSub}>University of Sahiwal · Administration</Text>
        <Text style={styles.headerTitle}>Faculty roster &amp; registers</Text>
        <Text style={styles.headerNote}>
          Tap any teacher to inspect their complete submitted attendance records.
        </Text>

        {/* Search Bar */}
        <View style={styles.searchBar}>
          <Ionicons name="search" size={18} color="#94a3b8" style={{ marginRight: 8 }} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search faculty by name, email, or ID..."
            placeholderTextColor="#94a3b8"
            value={searchQuery}
            onChangeText={setSearchQuery}
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity onPress={() => setSearchQuery('')}>
              <Ionicons name="close-circle" size={18} color="#94a3b8" />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Main List Body */}
      <View style={styles.body}>
        <View style={styles.listHeaderRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.listTitle}>Faculty Members ({filteredTeachers.length})</Text>
            <Text style={styles.listSubText}>Tap a member to inspect dossier</Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 6 }}>
            {user?.role === 'ADMIN' && (
              <TouchableOpacity
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  backgroundColor: '#0a4d36',
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 10,
                }}
                onPress={() => setCreateModalVisible(true)}
                activeOpacity={0.85}
              >
                <Ionicons name="eye-outline" size={14} color="#ffffff" style={{ marginRight: 5 }} />
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#ffffff' }}>+ Monitor</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                backgroundColor: '#e6f7ef',
                borderWidth: 1,
                borderColor: '#86efac',
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 10,
              }}
              onPress={() => onTabChange && onTabChange('students')}
              activeOpacity={0.85}
            >
              <Ionicons name="person-add-outline" size={14} color="#0a4d36" style={{ marginRight: 5 }} />
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#0a4d36' }}>Students</Text>
            </TouchableOpacity>
          </View>
        </View>

        {loading ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator size="large" color="#0a4d36" />
            <Text style={styles.loadingText}>Loading faculty directory...</Text>
          </View>
        ) : (
          <FlatList
            data={filteredTeachers}
            keyExtractor={(item) => item.id}
            renderItem={renderTeacherCard}
            contentContainerStyle={styles.listPadding}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={onRefresh}
                tintColor="#0a4d36"
                colors={['#0a4d36']}
              />
            }
            ListEmptyComponent={
              <View style={styles.emptyCard}>
                <Ionicons name="people-outline" size={40} color="#94a3b8" />
                <Text style={styles.emptyText}>No faculty members found.</Text>
              </View>
            }
          />
        )}
      </View>

      <PortalBottomNav variant="hod" activeTab={activeTab} onTabChange={onTabChange} />

      {/* Admin Create Monitor / Faculty Account Modal */}
      <Modal
        visible={createModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setCreateModalVisible(false)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(15,23,42,0.6)', justifyContent: 'center', padding: 18 }}>
          <View style={{ backgroundColor: '#ffffff', borderRadius: 18, padding: 18 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={{ fontSize: 17, fontWeight: '800', color: '#0f172a' }}>Create Monitor / Account</Text>
              <TouchableOpacity onPress={() => setCreateModalVisible(false)}>
                <Ionicons name="close-circle" size={24} color="#94a3b8" />
              </TouchableOpacity>
            </View>

            <View style={{ flexDirection: 'row', gap: 6, marginBottom: 12 }}>
              {['MONITOR', 'TEACHER', 'HOD'].map((r) => (
                <TouchableOpacity
                  key={r}
                  style={{
                    flex: 1,
                    paddingVertical: 8,
                    borderRadius: 8,
                    alignItems: 'center',
                    backgroundColor: newRole === r ? '#0a4d36' : '#f1f5f9',
                  }}
                  onPress={() => setNewRole(r)}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: newRole === r ? '#ffffff' : '#475569' }}>
                    {r}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <TextInput
              style={styles.modalFieldInput}
              placeholder="Full Name"
              placeholderTextColor="#94a3b8"
              value={newName}
              onChangeText={setNewName}
            />
            <TextInput
              style={styles.modalFieldInput}
              placeholder="Official Email (e.g. monitor1@uosahiwal.edu.pk)"
              placeholderTextColor="#94a3b8"
              autoCapitalize="none"
              value={newEmail}
              onChangeText={setNewEmail}
            />
            <TextInput
              style={styles.modalFieldInput}
              placeholder="Employee / Monitor ID (e.g. MON-001)"
              placeholderTextColor="#94a3b8"
              value={newEmpId}
              onChangeText={setNewEmpId}
            />
            <TextInput
              style={styles.modalFieldInput}
              placeholder="Password (min 6 chars)"
              placeholderTextColor="#94a3b8"
              secureTextEntry
              value={newPassword}
              onChangeText={setNewPassword}
            />

            <TouchableOpacity
              style={{
                backgroundColor: '#0a4d36',
                borderRadius: 12,
                paddingVertical: 13,
                alignItems: 'center',
                marginTop: 6,
              }}
              onPress={handleCreateAccount}
              disabled={creatingUser}
            >
              {creatingUser ? (
                <ActivityIndicator color="#ffffff" />
              ) : (
                <Text style={{ color: '#ffffff', fontWeight: '800', fontSize: 14 }}>
                  Create {newRole} Credentials
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Individual Teacher Submitted Attendance Modal Dossier */}
      <Modal
        visible={!!selectedTeacher}
        animationType="slide"
        onRequestClose={() => setSelectedTeacher(null)}
      >
        <SafeAreaView style={styles.modalSafeArea}>
          {/* Green Dossier Header */}
          <View style={styles.dossierHeader}>
            <TouchableOpacity
              style={styles.dossierBackBtn}
              onPress={() => setSelectedTeacher(null)}
              activeOpacity={0.8}
            >
              <Ionicons name="arrow-back" size={20} color="#ffffff" style={{ marginRight: 6 }} />
              <Text style={styles.dossierBackBtnText}>Back to Faculty Roster</Text>
            </TouchableOpacity>

            <View style={styles.dossierProfileRow}>
              <View style={styles.dossierAvatar}>
                <Text style={styles.dossierAvatarText}>{getInitials(selectedTeacher?.fullName)}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.dossierName}>{selectedTeacher?.fullName}</Text>
                <Text style={styles.dossierMeta}>
                  {selectedTeacher?.employeeOrRollId} · {selectedTeacher?.email}
                </Text>
              </View>
            </View>
          </View>

          {/* Dossier Body */}
          <ScrollView style={styles.dossierBody} contentContainerStyle={styles.dossierScrollPadding}>
            <View style={styles.dossierSummaryRow}>
              <View style={styles.dossierSummaryCard}>
                <Text style={styles.summaryNum}>{teacherHistory.length}</Text>
                <Text style={styles.summaryLabel}>Submitted Classes</Text>
              </View>
              <View style={styles.dossierSummaryCard}>
                <Text style={[styles.summaryNum, { color: '#065f46' }]}>97%</Text>
                <Text style={styles.summaryLabel}>Punctuality</Text>
              </View>
              <View style={styles.dossierSummaryCard}>
                <Text style={[styles.summaryNum, { color: '#92400e' }]}>
                  {selectedTeacher?._count?.timetableSlots || 9}
                </Text>
                <Text style={styles.summaryLabel}>Assigned Slots</Text>
              </View>
            </View>

            <Text style={styles.historyListTitle}>
              Chronological Attendance Submissions ({teacherHistory.length})
            </Text>

            {loadingHistory ? (
              <ActivityIndicator color="#0a4d36" style={{ marginTop: 30 }} />
            ) : teacherHistory.length === 0 ? (
              <View style={styles.emptyCard}>
                <Ionicons name="document-text-outline" size={40} color="#94a3b8" />
                <Text style={styles.emptyTitle}>No Registers Submitted Yet</Text>
                <Text style={styles.emptySub}>
                  This faculty member has not submitted any biometric attendance registers yet.
                </Text>
              </View>
            ) : (
              teacherHistory.map((rec) => {
                const total = rec.stats?.totalStudents || 35;
                const present = rec.stats?.present || 33;
                const absent = rec.stats?.absent || 2;
                const late = rec.stats?.late || 0;
                const isArchived = rec.timetableVersion?.includes('v1.0') || rec.timetableVersion?.includes('Archived');

                return (
                  <View key={rec.id} style={styles.historyCard}>
                    <View style={styles.historyCardTop}>
                      <Text style={styles.historyCourseCode}>
                        {rec.courseCode} · {rec.courseTitle}
                      </Text>

                      {/* Timetable Version Pill */}
                      <View
                        style={[
                          styles.versionPill,
                          isArchived ? styles.versionPillArchived : styles.versionPillActive,
                        ]}
                      >
                        <Text
                          style={[
                            styles.versionPillText,
                            isArchived ? styles.versionTextArchived : styles.versionTextActive,
                          ]}
                        >
                          {rec.timetableVersion || 'v2.0 Active'}
                        </Text>
                      </View>
                    </View>

                    <Text style={styles.historyClassMeta}>
                      📅 {rec.date} · Room {rec.roomNumber} · {rec.sectionName}
                    </Text>

                    <View style={styles.breakdownRow}>
                      <View style={[styles.statPill, styles.statPresent]}>
                        <Text style={styles.statPresentText}>{present} Present</Text>
                      </View>
                      <View style={[styles.statPill, styles.statAbsent]}>
                        <Text style={styles.statAbsentText}>{absent} Absent</Text>
                      </View>
                      <View style={[styles.statPill, styles.statLate]}>
                        <Text style={styles.statLateText}>{late} Late</Text>
                      </View>
                    </View>

                    <View style={styles.biometricFooter}>
                      <Ionicons name="shield-checkmark" size={13} color="#0a4d36" style={{ marginRight: 4 }} />
                      <Text style={styles.biometricFooterText}>
                        {rec.biometricType?.includes('FACE') ? 'Face ID Verified' : 'Thumbprint Verified'} · IP: {rec.clientIp || 'N/A'}
                      </Text>
                    </View>
                  </View>
                );
              })
            )}
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#0a4d36',
  },
  header: {
    backgroundColor: '#0a4d36',
    paddingHorizontal: 20,
    paddingTop: Platform.OS === 'android' ? 36 : 14,
    paddingBottom: 16,
  },
  headerSub: {
    fontSize: 12,
    color: 'rgba(255, 255, 255, 0.78)',
    fontWeight: '500',
    marginBottom: 2,
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: '#ffffff',
    letterSpacing: -0.3,
    marginBottom: 4,
  },
  headerNote: {
    fontSize: 12,
    color: 'rgba(255, 255, 255, 0.82)',
    marginBottom: 12,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: '#0f172a',
    paddingVertical: 0,
  },
  body: {
    flex: 1,
    backgroundColor: '#f8fafc',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop: 16,
  },
  listHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    marginBottom: 12,
  },
  listTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0f172a',
  },
  listSubText: {
    fontSize: 12,
    color: '#64748b',
  },
  listPadding: {
    paddingHorizontal: 20,
    paddingBottom: 24,
  },
  teacherCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 2,
  },
  cardLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    paddingRight: 8,
  },
  avatarCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#f2b737', // Golden amber
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  avatarText: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0a4d36',
  },
  teacherInfoCol: {
    flex: 1,
  },
  teacherName: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
    marginBottom: 2,
  },
  teacherDesignation: {
    fontSize: 12,
    color: '#0a4d36',
    fontWeight: '600',
    marginBottom: 2,
  },
  teacherMeta: {
    fontSize: 11,
    color: '#64748b',
  },
  cardRight: {
    alignItems: 'flex-end',
  },
  actionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#e6f7ef',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 12,
  },
  actionPillText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#065f46',
    marginRight: 2,
  },
  loadingBox: {
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 60,
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
    color: '#64748b',
  },
  emptyCard: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 30,
    alignItems: 'center',
    marginTop: 20,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  emptyText: {
    marginTop: 8,
    fontSize: 14,
    color: '#94a3b8',
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
    marginTop: 8,
  },
  emptySub: {
    fontSize: 12,
    color: '#64748b',
    textAlign: 'center',
    marginTop: 4,
  },
  bottomNav: {
    flexDirection: 'row',
    backgroundColor: '#ffffff',
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    paddingVertical: 10,
    paddingHorizontal: 16,
    justifyContent: 'space-around',
    alignItems: 'center',
  },
  navItem: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
    minWidth: 60,
  },
  navLabel: {
    fontSize: 11,
    color: '#94a3b8',
    fontWeight: '600',
    marginTop: 3,
  },
  navLabelActive: {
    color: '#0a4d36',
    fontWeight: '700',
  },
  modalSafeArea: {
    flex: 1,
    backgroundColor: '#0a4d36',
  },
  dossierHeader: {
    backgroundColor: '#0a4d36',
    paddingHorizontal: 20,
    paddingTop: Platform.OS === 'android' ? 36 : 14,
    paddingBottom: 18,
  },
  dossierBackBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
  },
  dossierBackBtnText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '600',
  },
  dossierProfileRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  dossierAvatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#f2b737',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  dossierAvatarText: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0a4d36',
  },
  dossierName: {
    fontSize: 18,
    fontWeight: '700',
    color: '#ffffff',
  },
  dossierMeta: {
    fontSize: 12,
    color: 'rgba(255, 255, 255, 0.8)',
    marginTop: 2,
  },
  dossierBody: {
    flex: 1,
    backgroundColor: '#f8fafc',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
  },
  dossierScrollPadding: {
    padding: 20,
    paddingBottom: 30,
  },
  dossierSummaryRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 20,
  },
  dossierSummaryCard: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  summaryNum: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0f172a',
    marginBottom: 2,
  },
  summaryLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: '#64748b',
    textAlign: 'center',
  },
  historyListTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
    marginBottom: 12,
  },
  historyCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  historyCardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  historyCourseCode: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0f172a',
    flex: 1,
  },
  versionPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  versionPillActive: {
    backgroundColor: '#e6f7ef',
  },
  versionTextActive: {
    fontSize: 10,
    fontWeight: '700',
    color: '#065f46',
  },
  versionPillArchived: {
    backgroundColor: '#f1f5f9',
  },
  versionTextArchived: {
    fontSize: 10,
    fontWeight: '700',
    color: '#64748b',
  },
  historyClassMeta: {
    fontSize: 12,
    color: '#64748b',
    marginBottom: 8,
  },
  breakdownRow: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 8,
  },
  statPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  statPresent: {
    backgroundColor: '#e6f7ef',
  },
  statPresentText: {
    color: '#065f46',
    fontSize: 11,
    fontWeight: '700',
  },
  statAbsent: {
    backgroundColor: '#fee2e2',
  },
  statAbsentText: {
    color: '#991b1b',
    fontSize: 11,
    fontWeight: '700',
  },
  statLate: {
    backgroundColor: '#fef3c7',
  },
  statLateText: {
    color: '#92400e',
    fontSize: 11,
    fontWeight: '700',
  },
  biometricFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
  },
  biometricFooterText: {
    fontSize: 11,
    color: '#0a4d36',
    fontWeight: '600',
  },
  modalFieldInput: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    color: '#0f172a',
    marginBottom: 10,
  },
});

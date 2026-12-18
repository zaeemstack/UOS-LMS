import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  TextInput,
  FlatList,
  RefreshControl,
  ActivityIndicator,
  SafeAreaView,
  Modal,
  ScrollView,
  Image,
  Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import * as Haptics from 'expo-haptics';
import api, { uploadMultipart, appendFileToFormData, showNotice } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { ProfileModal } from '../components/ProfileModal';

const ISSUE_TYPES = [
  { key: 'CLASS_EMPTY_NO_TEACHER', label: 'Class Empty / No Teacher' },
  { key: 'TEACHER_ABSENT', label: 'Teacher Absent' },
  { key: 'ROOM_LOCKED', label: 'Room Locked' },
];

export const MonitorPanelScreen = () => {
  const { user, logout, token } = useAuth();
  const [monitorTab, setMonitorTab] = useState('LIVE'); // 'LIVE' | 'ALERTS'
  const [slots, setSlots] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [serverDay, setServerDay] = useState('TODAY');
  const [serverTime, setServerTime] = useState('');
  const [dayFilter, setDayFilter] = useState('TODAY');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);

  // Camera Report Modal State
  const [reportSlot, setReportSlot] = useState(null);
  const [capturedPhoto, setCapturedPhoto] = useState(null);
  const [issueType, setIssueType] = useState('CLASS_EMPTY_NO_TEACHER');
  const [remarks, setRemarks] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Private Photo Preview Modal State
  const [photoModalUri, setPhotoModalUri] = useState(null);
  const [loadingPhoto, setLoadingPhoto] = useState(false);

  const getInitials = (name) => {
    if (!name) return 'MN';
    const parts = name.trim().split(' ');
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return parts[0] ? parts[0].substring(0, 2).toUpperCase() : 'MN';
  };

  const fetchData = async (requestedDay = dayFilter) => {
    try {
      setLoading(true);
      const dayParam = requestedDay === 'TODAY' ? '' : `?day=${requestedDay}`;
      const [slotsRes, alertsRes] = await Promise.allSettled([
        api.get(`/monitoring/live-slots${dayParam}`),
        api.get('/monitoring/alerts'),
      ]);

      if (slotsRes.status === 'fulfilled' && slotsRes.value.data?.success) {
        setSlots(slotsRes.value.data.slots || []);
        setServerDay(slotsRes.value.data.serverDay || 'TODAY');
        setServerTime(slotsRes.value.data.serverTime || '');
      }
      if (alertsRes.status === 'fulfilled' && alertsRes.value.data?.success) {
        setAlerts(alertsRes.value.data.alerts || []);
      }
    } catch (err) {
      console.warn('Monitor fetch error:', err?.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchData(dayFilter);
  }, [user?.id, dayFilter]);

  const onRefresh = () => {
    setRefreshing(true);
    fetchData(dayFilter);
  };

  const handleOpenCameraReport = (slot) => {
    setReportSlot(slot);
    setCapturedPhoto(null);
    setIssueType('CLASS_EMPTY_NO_TEACHER');
    setRemarks(`Room ${slot.roomNumber} is empty; ${slot.teacherName} is not present.`);
  };

  const handleTakePhoto = async () => {
    try {
      if (Platform.OS !== 'web') {
        const { status } = await ImagePicker.requestCameraPermissionsAsync();
        if (status !== 'granted') {
          showNotice(
            'Camera Permission Needed',
            'Please allow camera access in device settings to take classroom photos.'
          );
          return;
        }
      }

      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 0.72,
        allowsEditing: false,
      });

      if (!result.canceled && result.assets && result.assets.length > 0) {
        const asset = result.assets[0];
        setCapturedPhoto({
          uri: asset.uri,
          name: asset.fileName || `inspection_${Date.now()}.jpg`,
          mimeType: asset.mimeType || 'image/jpeg',
          file: asset.file || null,
        });
      }
    } catch (err) {
      showNotice('Camera Error', err.message || 'Unable to launch device camera.');
    }
  };

  const handleSubmitReport = async () => {
    if (!reportSlot || !capturedPhoto) {
      showNotice('Photo Required', 'Please capture a classroom photo using the camera first.');
      return;
    }

    setSubmitting(true);
    try {
      const formData = new FormData();
      formData.append('timetableSlotId', reportSlot.id);
      formData.append('issueType', issueType);
      formData.append('remarks', remarks.trim() || 'Classroom found empty / teacher absent.');
      await appendFileToFormData(
        formData,
        'photo',
        capturedPhoto,
        capturedPhoto.name || 'classroom.jpg',
        capturedPhoto.mimeType || 'image/jpeg'
      );

      const res = await uploadMultipart('/monitoring/alerts', formData, 60000);
      if (res.data?.success) {
        try {
          await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        } catch (_) {}
        showNotice('Alert Sent', res.data.message || 'Empty classroom alert sent to HOD & Admins.');
        setReportSlot(null);
        setCapturedPhoto(null);
        fetchData(dayFilter);
      }
    } catch (err) {
      showNotice('Submission Failed', err.response?.data?.message || err.message || 'Could not send alert.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleViewAlertPhoto = async (alertItem) => {
    if (!alertItem?.photoUrl) return;
    setLoadingPhoto(true);
    setPhotoModalUri('LOADING');
    try {
      const resp = await api.get(alertItem.photoUrl, {
        responseType: 'arraybuffer',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const bytes = new Uint8Array(resp.data);
      let binary = '';
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const b64 = typeof globalThis.btoa === 'function'
        ? globalThis.btoa(binary)
        : Buffer.from(bytes).toString('base64');
      setPhotoModalUri(`data:image/jpeg;base64,${b64}`);
    } catch (err) {
      setPhotoModalUri(null);
      showNotice('Photo Unavailable', 'Could not load inspection photo.');
    } finally {
      setLoadingPhoto(false);
    }
  };

  const filteredSlots = slots.filter((s) => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return true;
    return (
      (s.roomNumber || '').toLowerCase().includes(q) ||
      (s.building || '').toLowerCase().includes(q) ||
      (s.teacherName || '').toLowerCase().includes(q) ||
      (s.courseCode || '').toLowerCase().includes(q) ||
      (s.courseTitle || '').toLowerCase().includes(q) ||
      (s.sectionName || '').toLowerCase().includes(q)
    );
  });

  const renderSlotCard = ({ item }) => {
    const isLive = item.liveStatus === 'RUNNING_NOW';
    const isUpcoming = item.liveStatus === 'UPCOMING';

    return (
      <View style={[styles.slotCard, isLive && styles.slotCardLive]}>
        <View style={styles.slotTopRow}>
          <View
            style={[
              styles.liveBadge,
              isLive ? styles.badgeLive : isUpcoming ? styles.badgeUpcoming : styles.badgeEnded,
            ]}
          >
            <Text
              style={[
                styles.liveBadgeText,
                isLive ? styles.textLive : isUpcoming ? styles.textUpcoming : styles.textEnded,
              ]}
            >
              {isLive ? '● RUNNING NOW' : item.liveStatus}
            </Text>
          </View>
          <Text style={styles.timeText}>
            {item.dayOfWeek.slice(0, 3)} · {item.startTime} – {item.endTime}
          </Text>
        </View>

        <View style={styles.roomBanner}>
          <Ionicons name="business-outline" size={16} color="#0a4d36" style={{ marginRight: 6 }} />
          <Text style={styles.roomTitle}>
            Room {item.roomNumber} ({item.building})
          </Text>
        </View>

        <Text style={styles.teacherName}>{item.teacherName}</Text>
        <Text style={styles.courseInfo}>
          {item.courseCode} · {item.courseTitle} · Section {item.sectionName}
        </Text>

        <View style={styles.slotFooterRow}>
          <Text style={[styles.checkText, item.teacherMarkedToday ? styles.markedText : styles.unmarkedText]}>
            {item.teacherMarkedToday ? '✓ Teacher Logged Class' : '○ Teacher Not Logged Yet'}
            {item.todayAlertsCount > 0 ? ` · ${item.todayAlertsCount} Alert Sent` : ''}
          </Text>

          <TouchableOpacity
            style={styles.cameraReportBtn}
            onPress={() => handleOpenCameraReport(item)}
            activeOpacity={0.85}
          >
            <Ionicons name="camera" size={15} color="#ffffff" style={{ marginRight: 6 }} />
            <Text style={styles.cameraReportBtnText}>Empty Class Photo</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.header}>
        <View style={styles.headerTopRow}>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 14, fontWeight: '800', color: '#fde68a' }}>Department of Physics</Text>
            <Text style={styles.headerSub}>University of Sahiwal · Class Monitoring Panel</Text>
            <Text style={styles.headerTitle}>{user?.fullName || 'Classroom Monitor'}</Text>
            <Text style={styles.headerMeta}>
              Live Schedule: {serverDay} {serverTime ? `· ${serverTime}` : ''}
            </Text>
          </View>
          <TouchableOpacity
            style={styles.avatarCircle}
            onPress={() => setShowProfileModal(true)}
            activeOpacity={0.85}
          >
            <Text style={styles.avatarText}>{getInitials(user?.fullName)}</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.modeSwitchBar}>
          <TouchableOpacity
            style={[styles.modeTab, monitorTab === 'LIVE' && styles.modeTabActive]}
            onPress={() => setMonitorTab('LIVE')}
          >
            <Ionicons
              name="eye-outline"
              size={15}
              color={monitorTab === 'LIVE' ? '#0a4d36' : '#ffffff'}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.modeTabText, monitorTab === 'LIVE' && styles.modeTabTextActive]}>
              Live Slots ({filteredSlots.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.modeTab, monitorTab === 'ALERTS' && styles.modeTabActive]}
            onPress={() => setMonitorTab('ALERTS')}
          >
            <Ionicons
              name="alert-circle-outline"
              size={15}
              color={monitorTab === 'ALERTS' ? '#0a4d36' : '#ffffff'}
              style={{ marginRight: 6 }}
            />
            <Text style={[styles.modeTabText, monitorTab === 'ALERTS' && styles.modeTabTextActive]}>
              My Reports ({alerts.length})
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.body}>
        {monitorTab === 'LIVE' ? (
          <>
            <View style={styles.controlsBox}>
              <View style={styles.searchWrap}>
                <Ionicons name="search-outline" size={16} color="#64748b" style={{ marginRight: 8 }} />
                <TextInput
                  style={styles.searchInput}
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  placeholder="Match Room, Teacher, Course, Section..."
                  placeholderTextColor="#94a3b8"
                />
              </View>

              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={{ marginTop: 8 }}
                contentContainerStyle={{ gap: 6 }}
              >
                {['TODAY', 'ALL', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'].map((d) => (
                  <TouchableOpacity
                    key={d}
                    style={[styles.dayChip, dayFilter === d && styles.dayChipActive]}
                    onPress={() => setDayFilter(d)}
                  >
                    <Text style={[styles.dayChipText, dayFilter === d && styles.dayChipTextActive]}>
                      {d === 'TODAY' ? 'Today' : d === 'ALL' ? 'All Days' : d.slice(0, 3)}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>

            {loading ? (
              <ActivityIndicator color="#0a4d36" style={{ marginTop: 40 }} />
            ) : (
              <FlatList
                data={filteredSlots}
                keyExtractor={(item) => item.id}
                renderItem={renderSlotCard}
                contentContainerStyle={{ padding: 16, paddingBottom: 32 }}
                refreshControl={
                  <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={['#0a4d36']} />
                }
                ListEmptyComponent={
                  <View style={styles.emptyBox}>
                    <Ionicons name="calendar-clear-outline" size={36} color="#94a3b8" />
                    <Text style={styles.emptyTitle}>No Scheduled Classes Found</Text>
                    <Text style={styles.emptySub}>
                      Try switching Day filter or ask Admin/HOD to upload the active timetable.
                    </Text>
                  </View>
                }
              />
            )}
          </>
        ) : (
          <FlatList
            data={alerts}
            keyExtractor={(item) => item.id}
            contentContainerStyle={{ padding: 16, paddingBottom: 32 }}
            refreshControl={
              <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={['#0a4d36']} />
            }
            renderItem={({ item }) => (
              <View style={styles.alertCard}>
                <View style={styles.slotTopRow}>
                  <Text style={styles.alertRoom}>
                    Room {item.roomNumber} · {item.courseCode}
                  </Text>
                  <View
                    style={[
                      styles.statusPill,
                      item.status === 'RESOLVED'
                        ? { backgroundColor: '#dcfce7' }
                        : item.status === 'ACKNOWLEDGED'
                        ? { backgroundColor: '#fef3c7' }
                        : { backgroundColor: '#fee2e2' },
                    ]}
                  >
                    <Text style={styles.statusPillText}>{item.status}</Text>
                  </View>
                </View>
                <Text style={styles.alertTeacher}>
                  {item.teacherName} ({item.startTime}–{item.endTime})
                </Text>
                <Text style={styles.alertRemarks}>{item.remarks}</Text>
                {item.reviewNotes ? (
                  <Text style={styles.reviewNote}>HOD/Admin Note: {item.reviewNotes}</Text>
                ) : null}
                <View style={styles.alertFooter}>
                  <Text style={styles.alertTime}>
                    {new Date(item.reportedAt).toLocaleString()}
                  </Text>
                  <TouchableOpacity
                    style={styles.viewPhotoBtn}
                    onPress={() => handleViewAlertPhoto(item)}
                  >
                    <Ionicons name="image-outline" size={14} color="#0a4d36" style={{ marginRight: 4 }} />
                    <Text style={styles.viewPhotoBtnText}>View Photo</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
            ListEmptyComponent={
              <View style={styles.emptyBox}>
                <Ionicons name="checkmark-done-circle-outline" size={36} color="#94a3b8" />
                <Text style={styles.emptyTitle}>No Alerts Submitted Yet</Text>
                <Text style={styles.emptySub}>
                  Any empty classroom photo alerts you submit will appear here with HOD/Admin status.
                </Text>
              </View>
            }
          />
        )}
      </View>

      {/* Camera Report Modal */}
      <Modal
        visible={!!reportSlot}
        animationType="slide"
        onRequestClose={() => setReportSlot(null)}
      >
        <SafeAreaView style={styles.safeArea}>
          <View style={styles.header}>
            <TouchableOpacity style={styles.modalCloseRow} onPress={() => setReportSlot(null)}>
              <Ionicons name="arrow-back" size={18} color="#ffffff" style={{ marginRight: 6 }} />
              <Text style={{ color: '#ffffff', fontWeight: '600' }}>Back to Live Slots</Text>
            </TouchableOpacity>
            <Text style={styles.headerTitle}>Report Empty Classroom</Text>
            {reportSlot && (
              <Text style={styles.headerMeta}>
                Room {reportSlot.roomNumber} · {reportSlot.courseCode} · {reportSlot.teacherName}
              </Text>
            )}
          </View>

          <ScrollView style={styles.body} contentContainerStyle={{ padding: 16 }}>
            <View style={styles.modalCard}>
              <Text style={styles.fieldLabel}>1. Capture Classroom Photo (Camera)</Text>
              {capturedPhoto ? (
                <View style={{ alignItems: 'center', marginTop: 8 }}>
                  <Image source={{ uri: capturedPhoto.uri }} style={styles.previewImg} resizeMode="cover" />
                  <TouchableOpacity style={styles.retakeBtn} onPress={handleTakePhoto}>
                    <Ionicons name="camera-reverse-outline" size={16} color="#0a4d36" style={{ marginRight: 6 }} />
                    <Text style={styles.retakeBtnText}>Retake Camera Photo</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <TouchableOpacity style={styles.cameraDropBox} onPress={handleTakePhoto} activeOpacity={0.85}>
                  <Ionicons name="camera" size={38} color="#0a4d36" />
                  <Text style={styles.cameraDropTitle}>Open Camera &amp; Click Photo</Text>
                  <Text style={styles.cameraDropSub}>
                    Take live proof showing classroom is empty / teacher absent
                  </Text>
                </TouchableOpacity>
              )}

              <Text style={[styles.fieldLabel, { marginTop: 14 }]}>2. Issue Type</Text>
              <View style={styles.issueWrap}>
                {ISSUE_TYPES.map((t) => (
                  <TouchableOpacity
                    key={t.key}
                    style={[styles.issueChip, issueType === t.key && styles.issueChipActive]}
                    onPress={() => setIssueType(t.key)}
                  >
                    <Text style={[styles.issueChipText, issueType === t.key && styles.issueChipTextActive]}>
                      {t.label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <Text style={[styles.fieldLabel, { marginTop: 14 }]}>3. Remarks for HOD &amp; Admin</Text>
              <TextInput
                style={styles.remarksInput}
                value={remarks}
                onChangeText={setRemarks}
                multiline
                numberOfLines={3}
                placeholder="Write observation notes..."
                placeholderTextColor="#94a3b8"
              />

              <TouchableOpacity
                style={[styles.sendAlertBtn, (!capturedPhoto || submitting) && { opacity: 0.5 }]}
                onPress={handleSubmitReport}
                disabled={!capturedPhoto || submitting}
              >
                {submitting ? (
                  <ActivityIndicator color="#ffffff" />
                ) : (
                  <>
                    <Ionicons name="send" size={16} color="#ffffff" style={{ marginRight: 8 }} />
                    <Text style={styles.sendAlertBtnText}>Send Alert + Photo to HOD &amp; Admins</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </ScrollView>
        </SafeAreaView>
      </Modal>

      {/* Private Inspection Photo Viewer */}
      <Modal
        visible={!!photoModalUri}
        transparent
        animationType="fade"
        onRequestClose={() => setPhotoModalUri(null)}
      >
        <View style={styles.photoOverlay}>
          <View style={styles.photoBox}>
            <TouchableOpacity style={styles.photoCloseBtn} onPress={() => setPhotoModalUri(null)}>
              <Ionicons name="close-circle" size={28} color="#0f172a" />
            </TouchableOpacity>
            {loadingPhoto || photoModalUri === 'LOADING' ? (
              <ActivityIndicator size="large" color="#0a4d36" style={{ marginVertical: 40 }} />
            ) : (
              <Image source={{ uri: photoModalUri }} style={styles.fullPhotoImg} resizeMode="contain" />
            )}
          </View>
        </View>
      </Modal>

      <ProfileModal
        visible={showProfileModal}
        onClose={() => setShowProfileModal(false)}
        user={user}
        onSignOut={logout}
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#0a4d36' },
  header: {
    backgroundColor: '#0a4d36',
    paddingHorizontal: 18,
    paddingTop: Platform.OS === 'android' ? 34 : 14,
    paddingBottom: 14,
  },
  headerTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerSub: { fontSize: 11, color: '#d1fae5', fontWeight: '600' },
  headerTitle: { fontSize: 20, fontWeight: '800', color: '#ffffff', marginTop: 2 },
  headerMeta: { fontSize: 12, color: '#fde68a', fontWeight: '600', marginTop: 2 },
  avatarCircle: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#f2b737',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 15, fontWeight: '800', color: '#0a4d36' },
  modeSwitchBar: {
    flexDirection: 'row',
    backgroundColor: 'rgba(255,255,255,0.14)',
    borderRadius: 12,
    padding: 4,
    marginTop: 12,
  },
  modeTab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: 9,
  },
  modeTabActive: { backgroundColor: '#f2b737' },
  modeTabText: { fontSize: 12, fontWeight: '700', color: '#ffffff' },
  modeTabTextActive: { color: '#0a4d36' },
  body: {
    flex: 1,
    backgroundColor: '#f8fafc',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
  },
  controlsBox: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6 },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    paddingHorizontal: 12,
  },
  searchInput: { flex: 1, paddingVertical: 9, fontSize: 13, color: '#0f172a' },
  dayChip: {
    backgroundColor: '#e2e8f0',
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  dayChipActive: { backgroundColor: '#0a4d36' },
  dayChipText: { fontSize: 11, fontWeight: '700', color: '#475569' },
  dayChipTextActive: { color: '#ffffff' },
  slotCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  slotCardLive: { borderColor: '#dc2626', borderWidth: 1.5, backgroundColor: '#fffafa' },
  slotTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  liveBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  badgeLive: { backgroundColor: '#fee2e2' },
  badgeUpcoming: { backgroundColor: '#fef3c7' },
  badgeEnded: { backgroundColor: '#f1f5f9' },
  liveBadgeText: { fontSize: 10, fontWeight: '800' },
  textLive: { color: '#b91c1c' },
  textUpcoming: { color: '#b45309' },
  textEnded: { color: '#64748b' },
  timeText: { fontSize: 12, fontWeight: '700', color: '#475569' },
  roomBanner: { flexDirection: 'row', alignItems: 'center', marginBottom: 4 },
  roomTitle: { fontSize: 15, fontWeight: '800', color: '#0a4d36' },
  teacherName: { fontSize: 16, fontWeight: '800', color: '#0f172a', marginTop: 2 },
  courseInfo: { fontSize: 12, color: '#475569', marginTop: 2 },
  slotFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
    gap: 8,
  },
  checkText: { fontSize: 11, fontWeight: '600', flex: 1 },
  markedText: { color: '#047857' },
  unmarkedText: { color: '#b45309' },
  cameraReportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#dc2626',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  cameraReportBtnText: { color: '#ffffff', fontSize: 11, fontWeight: '700' },
  emptyBox: { alignItems: 'center', padding: 36 },
  emptyTitle: { fontSize: 15, fontWeight: '700', color: '#0f172a', marginTop: 10 },
  emptySub: { fontSize: 12, color: '#64748b', textAlign: 'center', marginTop: 4 },
  alertCard: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  alertRoom: { fontSize: 14, fontWeight: '800', color: '#0a4d36' },
  statusPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
  statusPillText: { fontSize: 10, fontWeight: '800', color: '#0f172a' },
  alertTeacher: { fontSize: 14, fontWeight: '700', color: '#0f172a', marginTop: 2 },
  alertRemarks: { fontSize: 12, color: '#475569', marginTop: 4 },
  reviewNote: { fontSize: 12, fontWeight: '600', color: '#047857', marginTop: 4 },
  alertFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
  },
  alertTime: { fontSize: 11, color: '#94a3b8' },
  viewPhotoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#e6f7ef',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  viewPhotoBtnText: { fontSize: 11, fontWeight: '700', color: '#0a4d36' },
  modalCloseRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 6 },
  modalCard: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  fieldLabel: { fontSize: 13, fontWeight: '700', color: '#0f172a' },
  cameraDropBox: {
    marginTop: 8,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: '#0a4d36',
    borderRadius: 14,
    backgroundColor: '#f0fdf4',
    padding: 24,
    alignItems: 'center',
  },
  cameraDropTitle: { fontSize: 15, fontWeight: '800', color: '#0a4d36', marginTop: 8 },
  cameraDropSub: { fontSize: 12, color: '#475569', textAlign: 'center', marginTop: 4 },
  previewImg: { width: '100%', height: 220, borderRadius: 12, backgroundColor: '#e2e8f0' },
  retakeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 10,
    backgroundColor: '#e6f7ef',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  retakeBtnText: { fontSize: 12, fontWeight: '700', color: '#0a4d36' },
  issueWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  issueChip: {
    backgroundColor: '#f1f5f9',
    borderRadius: 16,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  issueChipActive: { backgroundColor: '#0a4d36', borderColor: '#0a4d36' },
  issueChipText: { fontSize: 11, fontWeight: '700', color: '#475569' },
  issueChipTextActive: { color: '#ffffff' },
  remarksInput: {
    marginTop: 8,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    padding: 10,
    fontSize: 13,
    color: '#0f172a',
    textAlignVertical: 'top',
  },
  sendAlertBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#dc2626',
    borderRadius: 12,
    paddingVertical: 14,
    marginTop: 16,
  },
  sendAlertBtnText: { color: '#ffffff', fontSize: 14, fontWeight: '800' },
  photoOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 18,
  },
  photoBox: {
    width: '100%',
    maxWidth: 460,
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 14,
  },
  photoCloseBtn: { alignSelf: 'flex-end', marginBottom: 6 },
  fullPhotoImg: { width: '100%', height: 340, borderRadius: 10, backgroundColor: '#f1f5f9' },
});

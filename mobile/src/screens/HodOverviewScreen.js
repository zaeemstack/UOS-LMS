import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  RefreshControl,
  ActivityIndicator,
  Alert,
  SafeAreaView,
  Platform,
  Modal,
  Image,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import api, { showNotice } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { PortalBottomNav } from '../components/PortalBottomNav';

export const HodOverviewScreen = ({ onBack, onTabChange, activeTab = 'requests' }) => {
  const { user, token } = useAuth();
  const [overviewSection, setOverviewSection] = useState('ALERTS'); // 'ALERTS' | 'OVERRIDES'
  const [requests, setRequests] = useState([]);
  const [monitorAlerts, setMonitorAlerts] = useState([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [actionLoadingId, setActionLoadingId] = useState(null);
  const [photoModalUri, setPhotoModalUri] = useState(null);
  const [loadingPhoto, setLoadingPhoto] = useState(false);

  const fetchOverviewData = async () => {
    try {
      setLoading(true);
      const [reqRes, alertRes] = await Promise.allSettled([
        api.get('/admin/override-requests'),
        api.get('/monitoring/alerts'),
      ]);

      if (reqRes.status === 'fulfilled' && reqRes.value.data?.success) {
        const list = reqRes.value.data.requests || [];
        setRequests(
          list.map((r) => ({
            id: r.id,
            teacherName: r.teacher?.fullName || r.teacherName || 'Faculty Member',
            slotInfo: `${r.timetableSlot?.course?.code || r.slot?.course?.code || 'Course'} · ${r.timetableSlot?.startTime || r.slot?.startTime || ''} slot`,
            reason: r.reason || 'Late attendance unlock requested.',
            status: r.status || 'PENDING',
            timestamp: r.requestedAt ? new Date(r.requestedAt).toLocaleString() : '—',
          }))
        );
      } else {
        setRequests([]);
      }

      if (alertRes.status === 'fulfilled' && alertRes.value.data?.success) {
        const list = alertRes.value.data.alerts || [];
        setMonitorAlerts(list);
        if (list.some((a) => a.status === 'OPEN')) {
          setOverviewSection('ALERTS');
        }
      } else {
        setMonitorAlerts([]);
      }
    } catch (_) {
      setRequests([]);
      setMonitorAlerts([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchOverviewData();
  }, []);

  const onRefresh = () => {
    setRefreshing(true);
    fetchOverviewData();
  };

  const handleReviewAlert = async (id, status) => {
    setActionLoadingId(id);
    try {
      await api.post(`/monitoring/alerts/${id}/review`, { status });
      setMonitorAlerts((prev) =>
        prev.map((a) => (a.id === id ? { ...a, status, reviewedByName: user?.fullName } : a))
      );
      showNotice('Alert Updated', `Classroom inspection alert marked ${status}.`);
    } catch (err) {
      showNotice('Action Failed', err.response?.data?.message || err.message);
    } finally {
      setActionLoadingId(null);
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
    } catch (_) {
      setPhotoModalUri(null);
      showNotice('Photo Unavailable', 'Could not load monitoring photo.');
    } finally {
      setLoadingPhoto(false);
    }
  };

  const handleReview = async (id, decision) => {
    setActionLoadingId(id);
    try {
      await api.post('/admin/override-requests/review', {
        requestId: id,
        status: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
        notes: `Decision by HOD: ${decision}`,
      });

      try {
        await Haptics.notificationAsync(
          decision === 'APPROVE'
            ? Haptics.NotificationFeedbackType.Success
            : Haptics.NotificationFeedbackType.Warning
        );
      } catch (_) {}

      setRequests((prev) =>
        prev.map((r) => (r.id === id ? { ...r, status: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED' } : r))
      );

      Alert.alert(
        decision === 'APPROVE' ? 'Override Approved' : 'Request Rejected',
        `Attendance slot has been ${decision === 'APPROVE' ? 'unlocked for 15 minutes.' : 'marked permanently locked.'}`
      );
    } catch (err) {
      Alert.alert('Action Failed', err.message);
    } finally {
      setActionLoadingId(null);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      {/* Green Header */}
      <View style={styles.header}>
        {onBack && (
          <TouchableOpacity style={styles.backButton} onPress={onBack} activeOpacity={0.8}>
            <Ionicons name="arrow-back" size={20} color="#ffffff" style={{ marginRight: 6 }} />
            <Text style={styles.backButtonText}>Back to home</Text>
          </TouchableOpacity>
        )}

        <Text style={{ fontSize: 15, fontWeight: '800', color: '#fde68a' }}>
          {user?.department?.name || 'Department of Physics'}
        </Text>
        <Text style={styles.headerSubtitle}>
          University of Sahiwal · {user?.role === 'HOD' ? 'HOD Administration' : 'Department Administration'}
        </Text>
        <Text style={styles.headerTitle}>Department overview</Text>
      </View>

      {/* Main Body */}
      <ScrollView
        style={styles.contentBody}
        contentContainerStyle={styles.scrollPadding}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor="#0a4d36"
            colors={['#0a4d36']}
          />
        }
      >
        {/* 3 Live Stat KPI Cards */}
        <View style={styles.kpiRow}>
          <View style={[styles.kpiBox, styles.kpiBoxMarked]}>
            <Text style={[styles.kpiNumber, styles.kpiTextMarked]}>
              {requests.filter((r) => r.status === 'APPROVED').length}
            </Text>
            <Text style={[styles.kpiLabel, styles.kpiTextMarked]}>Approved</Text>
          </View>

          <View style={[styles.kpiBox, styles.kpiBoxLocked]}>
            <Text style={[styles.kpiNumber, styles.kpiTextLocked]}>
              {monitorAlerts.filter((a) => a.status === 'OPEN').length}
            </Text>
            <Text style={[styles.kpiLabel, styles.kpiTextLocked]}>Empty Alerts</Text>
          </View>

          <View style={[styles.kpiBox, styles.kpiBoxPending]}>
            <Text style={[styles.kpiNumber, styles.kpiTextPending]}>
              {requests.filter((r) => r.status === 'PENDING').length}
            </Text>
            <Text style={[styles.kpiLabel, styles.kpiTextPending]}>Pending</Text>
          </View>
        </View>

        {/* Sub-Switcher: Monitor Photo Alerts vs Override Requests */}
        <View style={styles.subTabRow}>
          <TouchableOpacity
            style={[styles.subTabBtn, overviewSection === 'ALERTS' && styles.subTabBtnActive]}
            onPress={() => setOverviewSection('ALERTS')}
          >
            <Text style={[styles.subTabText, overviewSection === 'ALERTS' && styles.subTabTextActive]}>
              Monitor Alerts ({monitorAlerts.length})
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.subTabBtn, overviewSection === 'OVERRIDES' && styles.subTabBtnActive]}
            onPress={() => setOverviewSection('OVERRIDES')}
          >
            <Text style={[styles.subTabText, overviewSection === 'OVERRIDES' && styles.subTabTextActive]}>
              Override Requests ({requests.length})
            </Text>
          </TouchableOpacity>
        </View>

        {overviewSection === 'ALERTS' ? (
          <>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Classroom Monitor Alerts</Text>
              <Text style={styles.sectionSub}>
                Live empty-classroom photos reported directly to HOD &amp; Admins
              </Text>
            </View>

            {loading ? (
              <ActivityIndicator size="large" color="#0a4d36" style={{ marginVertical: 20 }} />
            ) : monitorAlerts.length === 0 ? (
              <Text style={styles.emptyNoticeText}>No empty classroom alerts reported.</Text>
            ) : (
              monitorAlerts.map((item) => (
                <View key={item.id} style={styles.requestCard}>
                  <View style={styles.requestCardHeader}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.teacherName}>
                        Room {item.roomNumber} · {item.courseCode}
                      </Text>
                      <Text style={styles.slotDetailText}>
                        Teacher: {item.teacherName} · {item.startTime}–{item.endTime}
                      </Text>
                      <Text style={styles.slotDetailText}>
                        Reported by: {item.monitorName} · {new Date(item.reportedAt).toLocaleString()}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.decisionBadge,
                        item.status === 'RESOLVED'
                          ? styles.badgeApproved
                          : item.status === 'ACKNOWLEDGED'
                          ? { backgroundColor: '#fef3c7' }
                          : styles.badgeRejected,
                      ]}
                    >
                      <Text style={styles.decisionBadgeText}>{item.status}</Text>
                    </View>
                  </View>

                  <View style={styles.reasonBox}>
                    <Ionicons name="camera-outline" size={14} color="#64748b" style={{ marginRight: 6, marginTop: 2 }} />
                    <Text style={styles.reasonText}>{item.remarks}</Text>
                  </View>

                  <View style={styles.actionsRow}>
                    <TouchableOpacity
                      style={styles.photoPreviewBtn}
                      onPress={() => handleViewAlertPhoto(item)}
                      activeOpacity={0.85}
                    >
                      <Ionicons name="image-outline" size={16} color="#0a4d36" style={{ marginRight: 6 }} />
                      <Text style={styles.photoPreviewBtnText}>View Photo</Text>
                    </TouchableOpacity>

                    {item.status === 'OPEN' && (
                      <TouchableOpacity
                        style={styles.approveBtn}
                        onPress={() => handleReviewAlert(item.id, 'ACKNOWLEDGED')}
                        disabled={actionLoadingId === item.id}
                      >
                        <Text style={styles.approveBtnText}>Acknowledge</Text>
                      </TouchableOpacity>
                    )}

                    {item.status !== 'RESOLVED' && (
                      <TouchableOpacity
                        style={[styles.approveBtn, { backgroundColor: '#047857' }]}
                        onPress={() => handleReviewAlert(item.id, 'RESOLVED')}
                        disabled={actionLoadingId === item.id}
                      >
                        <Text style={styles.approveBtnText}>Resolve</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              ))
            )}
          </>
        ) : (
          <>
        {/* Override Requests Section */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Override requests</Text>
          <Text style={styles.sectionSub}>Teachers requesting unlocked attendance for late slots</Text>
        </View>

        {loading ? (
          <ActivityIndicator size="large" color="#0a4d36" style={{ marginVertical: 20 }} />
        ) : (
          requests.map((item) => (
            <View key={item.id} style={styles.requestCard}>
              <View style={styles.requestCardHeader}>
                <View>
                  <Text style={styles.teacherName}>{item.teacherName}</Text>
                  <Text style={styles.slotDetailText}>{item.slotInfo}</Text>
                </View>
                {item.status !== 'PENDING' && (
                  <View
                    style={[
                      styles.decisionBadge,
                      item.status === 'APPROVED' ? styles.badgeApproved : styles.badgeRejected,
                    ]}
                  >
                    <Text
                      style={[
                        styles.decisionBadgeText,
                        item.status === 'APPROVED' ? styles.textApproved : styles.textRejected,
                      ]}
                    >
                      {item.status}
                    </Text>
                  </View>
                )}
              </View>

              {/* Reason Box */}
              <View style={styles.reasonBox}>
                <Ionicons name="chatbubble-ellipses-outline" size={14} color="#64748b" style={{ marginRight: 6, marginTop: 2 }} />
                <Text style={styles.reasonText}>{item.reason}</Text>
              </View>

              {/* Action Buttons if PENDING */}
              {item.status === 'PENDING' ? (
                <View style={styles.actionsRow}>
                  <TouchableOpacity
                    style={styles.approveBtn}
                    onPress={() => handleReview(item.id, 'APPROVE')}
                    disabled={actionLoadingId === item.id}
                    activeOpacity={0.88}
                  >
                    {actionLoadingId === item.id ? (
                      <ActivityIndicator size="small" color="#ffffff" />
                    ) : (
                      <>
                        <Ionicons name="checkmark-circle-outline" size={16} color="#ffffff" style={{ marginRight: 6 }} />
                        <Text style={styles.approveBtnText}>Approve</Text>
                      </>
                    )}
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.rejectBtn}
                    onPress={() => handleReview(item.id, 'REJECT')}
                    disabled={actionLoadingId === item.id}
                    activeOpacity={0.88}
                  >
                    <Ionicons name="close-circle-outline" size={16} color="#dc2626" style={{ marginRight: 6 }} />
                    <Text style={styles.rejectBtnText}>Reject</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
            </View>
          ))
        )}
          </>
        )}

        {/* Dynamic Override Summary Card */}
        <View style={styles.punctualityCard}>
          <View style={styles.punctualityHeader}>
            <Text style={styles.punctualityTitle}>Override Requests Summary</Text>
            <Text style={styles.punctualityPct}>
              {requests.filter((r) => r.status === 'PENDING').length} Pending
            </Text>
          </View>

          <View style={styles.progressTrack}>
            <View
              style={[
                styles.progressFill,
                {
                  width: `${
                    requests.length > 0
                      ? Math.round(
                          (requests.filter((r) => r.status !== 'PENDING').length / requests.length) *
                            100
                        )
                      : 0
                  }%`,
                },
              ]}
            />
          </View>

          <Text style={styles.punctualitySub}>
            {requests.filter((r) => r.status !== 'PENDING').length} of {requests.length} requests reviewed
          </Text>
        </View>
      </ScrollView>

      <PortalBottomNav variant="hod" activeTab={activeTab} onTabChange={onTabChange} />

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
    paddingBottom: 22,
  },
  backButton: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
  },
  backButtonText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '600',
  },
  headerSubtitle: {
    fontSize: 13,
    color: 'rgba(255, 255, 255, 0.8)',
    fontWeight: '500',
    marginBottom: 4,
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: '#ffffff',
    letterSpacing: -0.3,
  },
  contentBody: {
    flex: 1,
    backgroundColor: '#f8fafc',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
  },
  scrollPadding: {
    padding: 20,
    paddingBottom: 30,
  },
  kpiRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 24,
  },
  kpiBox: {
    flex: 1,
    borderRadius: 16,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  kpiBoxMarked: {
    backgroundColor: '#e6f7ef',
    borderColor: '#a7f3d0',
  },
  kpiTextMarked: {
    color: '#065f46',
  },
  kpiBoxLocked: {
    backgroundColor: '#fee2e2',
    borderColor: '#fecaca',
  },
  kpiTextLocked: {
    color: '#991b1b',
  },
  kpiBoxPending: {
    backgroundColor: '#fef3c7',
    borderColor: '#fde68a',
  },
  kpiTextPending: {
    color: '#92400e',
  },
  kpiNumber: {
    fontSize: 22,
    fontWeight: '800',
    marginBottom: 2,
  },
  kpiLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  sectionHeader: {
    marginBottom: 12,
  },
  sectionTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#0f172a',
    marginBottom: 2,
  },
  sectionSub: {
    fontSize: 12,
    color: '#64748b',
    fontWeight: '500',
  },
  requestCard: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 5,
    elevation: 2,
  },
  requestCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 10,
  },
  teacherName: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
    marginBottom: 2,
  },
  slotDetailText: {
    fontSize: 12,
    color: '#64748b',
    fontWeight: '500',
  },
  decisionBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  badgeApproved: {
    backgroundColor: '#e6f7ef',
  },
  textApproved: {
    color: '#065f46',
    fontSize: 11,
    fontWeight: '700',
  },
  badgeRejected: {
    backgroundColor: '#fee2e2',
  },
  textRejected: {
    color: '#991b1b',
    fontSize: 11,
    fontWeight: '700',
  },
  decisionBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  reasonBox: {
    flexDirection: 'row',
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
  },
  reasonText: {
    fontSize: 12,
    color: '#334155',
    lineHeight: 17,
    flex: 1,
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  approveBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0a4d36', // Solid deep green
    paddingVertical: 10,
    borderRadius: 10,
  },
  approveBtnText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '700',
  },
  rejectBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#fca5a5',
    paddingVertical: 10,
    borderRadius: 10,
  },
  rejectBtnText: {
    color: '#dc2626',
    fontSize: 13,
    fontWeight: '700',
  },
  punctualityCard: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 16,
    marginTop: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 5,
    elevation: 2,
  },
  punctualityHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  punctualityTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0f172a',
  },
  punctualityPct: {
    fontSize: 12,
    fontWeight: '700',
    color: '#065f46',
  },
  progressTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: '#e2e8f0',
    overflow: 'hidden',
    marginBottom: 8,
  },
  progressFill: {
    height: '100%',
    backgroundColor: '#0a4d36',
    borderRadius: 4,
  },
  punctualitySub: {
    fontSize: 12,
    color: '#64748b',
    fontWeight: '500',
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
  subTabRow: {
    flexDirection: 'row',
    backgroundColor: '#e2e8f0',
    borderRadius: 12,
    padding: 4,
    marginBottom: 14,
  },
  subTabBtn: {
    flex: 1,
    paddingVertical: 8,
    alignItems: 'center',
    borderRadius: 9,
  },
  subTabBtnActive: { backgroundColor: '#0a4d36' },
  subTabText: { fontSize: 12, fontWeight: '700', color: '#475569' },
  subTabTextActive: { color: '#ffffff' },
  emptyNoticeText: {
    textAlign: 'center',
    color: '#64748b',
    fontSize: 13,
    paddingVertical: 20,
  },
  photoPreviewBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#e6f7ef',
    borderWidth: 1,
    borderColor: '#86efac',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  photoPreviewBtnText: { color: '#0a4d36', fontSize: 12, fontWeight: '700' },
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

import React, { useState, useEffect, useMemo } from 'react';
import {
  StyleSheet,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  SafeAreaView,
  Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';
import { PortalBottomNav } from '../components/PortalBottomNav';

export const AttendanceSearchCalculatorScreen = ({ onTabChange, activeTab = 'calculator' }) => {
  const { user } = useAuth();
  const isHodOrAdmin = user?.role === 'HOD' || user?.role === 'ADMIN';

  // Search state
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('ALL'); // 'ALL' | 'STUDENT' | 'TEACHER'
  const [results, setResults] = useState([]);
  const [selectedPerson, setSelectedPerson] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Attendance Percentage Calculator state
  const [calcPresent, setCalcPresent] = useState('0');
  const [calcAbsent, setCalcAbsent] = useState('0');
  const [calcLate, setCalcLate] = useState('0');
  const [calcTargetPct, setCalcTargetPct] = useState('75');
  const [simAttendNext, setSimAttendNext] = useState('0');
  const [simMissNext, setSimMissNext] = useState('0');

  const runSearch = async (searchText = query, filterRole = roleFilter) => {
    try {
      setLoading(true);
      setErrorMsg('');
      const res = await api.get('/reports/person-attendance', {
        params: { q: searchText.trim(), role: filterRole },
      });
      if (res.data?.success) {
        const list = res.data.results || [];
        setResults(list);
        if (list.length > 0) {
          const keepCurrent = selectedPerson && list.find((p) => p.id === selectedPerson.id);
          const pick = keepCurrent || list[0];
          setSelectedPerson(pick);
          syncCalculatorFromPerson(pick);
        } else {
          setSelectedPerson(null);
        }
      } else {
        setResults([]);
        setSelectedPerson(null);
      }
    } catch (err) {
      setErrorMsg(err.response?.data?.message || err.message || 'Unable to fetch attendance records.');
      setResults([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    runSearch('', 'ALL');
  }, [user?.id]);

  const syncCalculatorFromPerson = (person) => {
    if (!person?.summary) return;
    setCalcPresent(String(person.summary.present ?? 0));
    setCalcAbsent(String(person.summary.absent ?? 0));
    setCalcLate(String(person.summary.late ?? 0));
    setSimAttendNext('0');
    setSimMissNext('0');
  };

  const handleSelectPerson = (person) => {
    try {
      Haptics.selectionAsync();
    } catch (_) {}
    setSelectedPerson(person);
    syncCalculatorFromPerson(person);
  };

  // Live Calculator computations
  const calcStats = useMemo(() => {
    const p = Math.max(0, parseInt(calcPresent, 10) || 0);
    const a = Math.max(0, parseInt(calcAbsent, 10) || 0);
    const l = Math.max(0, parseInt(calcLate, 10) || 0);
    const target = Math.min(100, Math.max(1, parseFloat(calcTargetPct) || 75));
    const addAttend = Math.max(0, parseInt(simAttendNext, 10) || 0);
    const addMiss = Math.max(0, parseInt(simMissNext, 10) || 0);

    const attended = p + l;
    const total = p + a + l;
    const currentPct = total > 0 ? Number(((attended / total) * 100).toFixed(2)) : 0;

    // Classes needed to reach target %: (attended + x) / (total + x) >= target/100
    let classesNeeded = 0;
    if (total === 0 || currentPct < target) {
      if (target >= 100) {
        classesNeeded = a > 0 ? Infinity : 0;
      } else {
        const raw = ((target / 100) * total - attended) / (1 - target / 100);
        classesNeeded = Math.max(0, Math.ceil(raw - 1e-9));
      }
    }

    // Classes allowed to miss while staying >= target %: attended / (total + y) >= target/100
    let canMissSafely = 0;
    if (total > 0 && currentPct >= target) {
      const rawMiss = (attended * 100) / target - total;
      canMissSafely = Math.max(0, Math.floor(rawMiss + 1e-9));
    }

    const simAttended = attended + addAttend;
    const simTotal = total + addAttend + addMiss;
    const projectedPct = simTotal > 0 ? Number(((simAttended / simTotal) * 100).toFixed(2)) : 0;

    return {
      present: p,
      absent: a,
      late: l,
      attended,
      total,
      target,
      currentPct,
      classesNeeded,
      canMissSafely,
      simTotal,
      simAttended,
      projectedPct,
      isEligible: currentPct >= target,
      isProjectedEligible: projectedPct >= target,
    };
  }, [calcPresent, calcAbsent, calcLate, calcTargetPct, simAttendNext, simMissNext]);

  const roleChips = [
    { key: 'ALL', label: 'All' },
    { key: 'STUDENT', label: 'Students' },
    ...(isHodOrAdmin ? [{ key: 'TEACHER', label: 'Teachers' }] : []),
  ];

  return (
    <SafeAreaView style={styles.safeArea}>
      {/* Green Header */}
      <View style={styles.header}>
        <Text style={{ fontSize: 15, fontWeight: '800', color: '#fde68a' }}>Department of Physics</Text>
        <Text style={styles.headerSub}>University of Sahiwal · Attendance Analytics</Text>
        <Text style={styles.headerTitle}>Attendance Search &amp; Calculator</Text>
        <Text style={styles.headerNote}>
          Search any {isHodOrAdmin ? 'Teacher or Student' : 'Student'} to view Present, Absent, Total &amp; % across all timetable versions.
        </Text>
      </View>

      <ScrollView
        style={styles.body}
        contentContainerStyle={styles.bodyContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Search Input + Filter Chips Card */}
        <View style={styles.card}>
          <Text style={styles.sectionHeading}>Find Teacher or Student</Text>

          <View style={styles.searchRow}>
            <View style={styles.searchInputWrap}>
              <Ionicons name="search-outline" size={18} color="#64748b" style={{ marginRight: 8 }} />
              <TextInput
                style={styles.searchInput}
                value={query}
                onChangeText={setQuery}
                onSubmitEditing={() => runSearch(query, roleFilter)}
                placeholder="Enter name, roll no, or employee ID..."
                placeholderTextColor="#94a3b8"
                autoCapitalize="none"
                returnKeyType="search"
              />
              {query.length > 0 && (
                <TouchableOpacity
                  onPress={() => {
                    setQuery('');
                    runSearch('', roleFilter);
                  }}
                >
                  <Ionicons name="close-circle" size={18} color="#94a3b8" />
                </TouchableOpacity>
              )}
            </View>
            <TouchableOpacity
              style={styles.searchBtn}
              onPress={() => runSearch(query, roleFilter)}
              activeOpacity={0.85}
            >
              <Text style={styles.searchBtnText}>Search</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.filterRow}>
            {roleChips.map((chip) => {
              const active = roleFilter === chip.key;
              return (
                <TouchableOpacity
                  key={chip.key}
                  style={[styles.filterChip, active && styles.filterChipActive]}
                  onPress={() => {
                    setRoleFilter(chip.key);
                    runSearch(query, chip.key);
                  }}
                >
                  <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>
                    {chip.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {errorMsg ? <Text style={styles.errorText}>{errorMsg}</Text> : null}

          {loading ? (
            <ActivityIndicator color="#0a4d36" style={{ marginVertical: 14 }} />
          ) : results.length === 0 ? (
            <Text style={styles.emptySearchText}>
              No matching records found. Try searching another name or use the calculator below manually.
            </Text>
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ marginTop: 10 }}
              contentContainerStyle={{ gap: 8 }}
            >
              {results.map((person) => {
                const isSelected = selectedPerson?.id === person.id;
                return (
                  <TouchableOpacity
                    key={person.id}
                    style={[styles.personPill, isSelected && styles.personPillActive]}
                    onPress={() => handleSelectPerson(person)}
                    activeOpacity={0.85}
                  >
                    <View style={styles.personPillTop}>
                      <Text style={[styles.personPillRole, isSelected && { color: '#fde68a' }]}>
                        {person.role}
                      </Text>
                      <Text style={[styles.personPillPct, isSelected && { color: '#ffffff' }]}>
                        {person.summary?.percentage ?? 0}%
                      </Text>
                    </View>
                    <Text
                      style={[styles.personPillName, isSelected && { color: '#ffffff' }]}
                      numberOfLines={1}
                    >
                      {person.fullName}
                    </Text>
                    <Text
                      style={[styles.personPillId, isSelected && { color: '#d1fae5' }]}
                      numberOfLines={1}
                    >
                      {person.identifier || person.email}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          )}
        </View>

        {/* Selected Person Attendance Report */}
        {selectedPerson && (
          <View style={styles.card}>
            <View style={styles.personHeaderRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.personName}>{selectedPerson.fullName}</Text>
                <Text style={styles.personMeta}>
                  {selectedPerson.role} · {selectedPerson.identifier} · {selectedPerson.department}
                </Text>
              </View>
              <View
                style={[
                  styles.eligibilityBadge,
                  selectedPerson.summary?.isEligible ? styles.eligibleBg : styles.shortageBg,
                ]}
              >
                <Text
                  style={[
                    styles.eligibilityText,
                    selectedPerson.summary?.isEligible ? styles.eligibleText : styles.shortageText,
                  ]}
                >
                  {selectedPerson.summary?.percentage ?? 0}% ·{' '}
                  {selectedPerson.summary?.isEligible ? 'Eligible' : 'Shortage'}
                </Text>
              </View>
            </View>

            {/* Primary Present / Absent / Late / Total / % Cards */}
            <View style={styles.statsGrid}>
              <View style={[styles.statBox, { backgroundColor: '#ecfdf5' }]}>
                <Text style={[styles.statNum, { color: '#047857' }]}>
                  {selectedPerson.summary?.present ?? 0}
                </Text>
                <Text style={styles.statLabel}>Present</Text>
              </View>
              <View style={[styles.statBox, { backgroundColor: '#fef2f2' }]}>
                <Text style={[styles.statNum, { color: '#dc2626' }]}>
                  {selectedPerson.summary?.absent ?? 0}
                </Text>
                <Text style={styles.statLabel}>Absent</Text>
              </View>
              <View style={[styles.statBox, { backgroundColor: '#fffbeb' }]}>
                <Text style={[styles.statNum, { color: '#b45309' }]}>
                  {selectedPerson.summary?.late ?? 0}
                </Text>
                <Text style={styles.statLabel}>Late</Text>
              </View>
              <View style={[styles.statBox, { backgroundColor: '#f1f5f9' }]}>
                <Text style={[styles.statNum, { color: '#0f172a' }]}>
                  {selectedPerson.summary?.total ?? 0}
                </Text>
                <Text style={styles.statLabel}>Total</Text>
              </View>
            </View>

            {selectedPerson.role !== 'STUDENT' && (
              <View style={styles.teacherExtraRow}>
                <Text style={styles.teacherExtraText}>
                  Class Student Attendance Across Sessions:{' '}
                  <Text style={{ fontWeight: '800', color: '#0a4d36' }}>
                    {selectedPerson.summary?.classStudentPercentage ?? 0}%
                  </Text>{' '}
                  ({selectedPerson.summary?.studentPresent ?? 0} P / {selectedPerson.summary?.studentAbsent ?? 0} A out of{' '}
                  {selectedPerson.summary?.studentTotal ?? 0})
                </Text>
              </View>
            )}

            {/* Timetable Versions Included */}
            {selectedPerson.versions?.length > 0 && (
              <View style={{ marginTop: 12 }}>
                <Text style={styles.subTitle}>Timetable Versions Included (Active + Archived)</Text>
                <View style={styles.versionPillsWrap}>
                  {selectedPerson.versions.map((v) => (
                    <View key={v.versionCode} style={styles.versionTag}>
                      <Text style={styles.versionTagText}>
                        {v.versionCode} ({v.isActive ? 'Active' : 'Archived'}): {v.present}P / {v.absent}A / {v.total}T
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            )}

            {/* Subject-wise Breakdown */}
            {selectedPerson.courses?.length > 0 && (
              <View style={{ marginTop: 14 }}>
                <Text style={styles.subTitle}>Subject-Wise Attendance Breakdown</Text>
                {selectedPerson.courses.map((c, idx) => (
                  <View key={`${c.code}-${idx}`} style={styles.courseRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.courseTitle}>
                        {c.code} · {c.title}
                      </Text>
                      <Text style={styles.courseSub}>
                        {c.section ? `Section ${c.section}` : ''}
                        {c.teacherName ? ` · ${c.teacherName}` : ''}
                      </Text>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={styles.coursePct}>{c.percentage}%</Text>
                      <Text style={styles.courseCounts}>
                        {c.present}P · {c.absent}A · {c.total}T
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            )}
          </View>
        )}

        {/* Interactive Attendance % Calculator */}
        <View style={styles.card}>
          <View style={styles.calcHeaderRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.sectionHeading}>Attendance Percentage Calculator</Text>
              <Text style={styles.calcSub}>
                Enter Present, Absent &amp; Target % (or auto-load from searched person above).
              </Text>
            </View>
            {selectedPerson && (
              <TouchableOpacity
                style={styles.reloadBtn}
                onPress={() => syncCalculatorFromPerson(selectedPerson)}
              >
                <Text style={styles.reloadBtnText}>Sync Person</Text>
              </TouchableOpacity>
            )}
          </View>

          <View style={styles.calcInputGrid}>
            <View style={styles.calcField}>
              <Text style={styles.inputLabel}>Present</Text>
              <TextInput
                style={styles.numInput}
                value={calcPresent}
                onChangeText={setCalcPresent}
                keyboardType="numeric"
              />
            </View>
            <View style={styles.calcField}>
              <Text style={styles.inputLabel}>Absent</Text>
              <TextInput
                style={styles.numInput}
                value={calcAbsent}
                onChangeText={setCalcAbsent}
                keyboardType="numeric"
              />
            </View>
            <View style={styles.calcField}>
              <Text style={styles.inputLabel}>Late</Text>
              <TextInput
                style={styles.numInput}
                value={calcLate}
                onChangeText={setCalcLate}
                keyboardType="numeric"
              />
            </View>
            <View style={styles.calcField}>
              <Text style={styles.inputLabel}>Target %</Text>
              <TextInput
                style={styles.numInput}
                value={calcTargetPct}
                onChangeText={setCalcTargetPct}
                keyboardType="numeric"
              />
            </View>
          </View>

          {/* Computed Live Result */}
          <View
            style={[
              styles.calcResultBanner,
              { backgroundColor: calcStats.isEligible ? '#ecfdf5' : '#fef2f2' },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text style={styles.calcBigLabel}>Calculated Attendance</Text>
              <Text
                style={[
                  styles.calcBigValue,
                  { color: calcStats.isEligible ? '#047857' : '#dc2626' },
                ]}
              >
                {calcStats.currentPct}%
              </Text>
              <Text style={styles.calcDetailLine}>
                Attended {calcStats.attended} out of {calcStats.total} total classes
              </Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={styles.calcAdviceTitle}>
                {calcStats.isEligible ? 'Safe Margin' : 'Required Classes'}
              </Text>
              <Text
                style={[
                  styles.calcAdviceValue,
                  { color: calcStats.isEligible ? '#047857' : '#b91c1c' },
                ]}
              >
                {calcStats.isEligible
                  ? `Can miss ${calcStats.canMissSafely}`
                  : Number.isFinite(calcStats.classesNeeded)
                  ? `Attend +${calcStats.classesNeeded}`
                  : '100% unreachable'}
              </Text>
              <Text style={styles.calcDetailLine}>for {calcStats.target}% rule</Text>
            </View>
          </View>

          {/* What-If Simulator */}
          <Text style={[styles.subTitle, { marginTop: 12 }]}>What-If Simulator (Upcoming Classes)</Text>
          <View style={styles.calcInputGrid}>
            <View style={[styles.calcField, { flex: 1 }]}>
              <Text style={styles.inputLabel}>If Attends Next</Text>
              <TextInput
                style={styles.numInput}
                value={simAttendNext}
                onChangeText={setSimAttendNext}
                keyboardType="numeric"
              />
            </View>
            <View style={[styles.calcField, { flex: 1 }]}>
              <Text style={styles.inputLabel}>If Misses Next</Text>
              <TextInput
                style={styles.numInput}
                value={simMissNext}
                onChangeText={setSimMissNext}
                keyboardType="numeric"
              />
            </View>
          </View>

          <View style={styles.projectedRow}>
            <Text style={styles.projectedText}>
              Projected Total: {calcStats.simAttended} / {calcStats.simTotal} →{' '}
              <Text
                style={{
                  fontWeight: '800',
                  color: calcStats.isProjectedEligible ? '#047857' : '#dc2626',
                }}
              >
                {calcStats.projectedPct}%
              </Text>
            </Text>
            <TouchableOpacity
              onPress={() => {
                setCalcPresent('0');
                setCalcAbsent('0');
                setCalcLate('0');
                setCalcTargetPct('75');
                setSimAttendNext('0');
                setSimMissNext('0');
              }}
            >
              <Text style={styles.resetLink}>Clear</Text>
            </TouchableOpacity>
          </View>
        </View>
      </ScrollView>

      <PortalBottomNav
        variant={isHodOrAdmin ? 'hod' : 'teacher'}
        activeTab={activeTab}
        onTabChange={onTabChange}
      />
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
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: '#ffffff',
    marginTop: 2,
  },
  headerNote: {
    fontSize: 12,
    color: 'rgba(255, 255, 255, 0.82)',
    marginTop: 4,
    lineHeight: 16,
  },
  body: {
    flex: 1,
    backgroundColor: '#f8fafc',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
  },
  bodyContent: {
    padding: 16,
    paddingBottom: 32,
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 16,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 2,
  },
  sectionHeading: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 10,
    gap: 8,
  },
  searchInputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f1f5f9',
    borderRadius: 12,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  searchInput: {
    flex: 1,
    paddingVertical: 10,
    fontSize: 14,
    color: '#0f172a',
  },
  searchBtn: {
    backgroundColor: '#0a4d36',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  searchBtnText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 13,
  },
  filterRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 10,
  },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  filterChipActive: {
    backgroundColor: '#0a4d36',
    borderColor: '#0a4d36',
  },
  filterChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
  },
  filterChipTextActive: {
    color: '#ffffff',
  },
  errorText: {
    color: '#dc2626',
    fontSize: 12,
    marginTop: 8,
  },
  emptySearchText: {
    fontSize: 13,
    color: '#64748b',
    marginTop: 12,
    textAlign: 'center',
  },
  personPill: {
    width: 170,
    backgroundColor: '#f8fafc',
    borderRadius: 12,
    padding: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  personPillActive: {
    backgroundColor: '#0a4d36',
    borderColor: '#0a4d36',
  },
  personPillTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  personPillRole: {
    fontSize: 10,
    fontWeight: '700',
    color: '#0a4d36',
  },
  personPillPct: {
    fontSize: 12,
    fontWeight: '800',
    color: '#0f172a',
  },
  personPillName: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
  },
  personPillId: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 2,
  },
  personHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  personName: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0f172a',
  },
  personMeta: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
  },
  eligibilityBadge: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
  },
  eligibleBg: { backgroundColor: '#dcfce7' },
  shortageBg: { backgroundColor: '#fee2e2' },
  eligibilityText: { fontSize: 12, fontWeight: '800' },
  eligibleText: { color: '#166534' },
  shortageText: { color: '#b91c1c' },
  statsGrid: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 14,
  },
  statBox: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: 'center',
  },
  statNum: {
    fontSize: 18,
    fontWeight: '800',
  },
  statLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
    marginTop: 2,
  },
  teacherExtraRow: {
    marginTop: 10,
    backgroundColor: '#f8fafc',
    padding: 10,
    borderRadius: 10,
  },
  teacherExtraText: {
    fontSize: 12,
    color: '#334155',
  },
  subTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
    marginBottom: 6,
  },
  versionPillsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  versionTag: {
    backgroundColor: '#f1f5f9',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  versionTagText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#334155',
  },
  courseRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
  },
  courseTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
  },
  courseSub: {
    fontSize: 11,
    color: '#64748b',
    marginTop: 1,
  },
  coursePct: {
    fontSize: 14,
    fontWeight: '800',
    color: '#0a4d36',
  },
  courseCounts: {
    fontSize: 11,
    color: '#64748b',
  },
  calcHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  calcSub: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
  },
  reloadBtn: {
    backgroundColor: '#ecfdf5',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: '#a7f3d0',
  },
  reloadBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#047857',
  },
  calcInputGrid: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 10,
  },
  calcField: {
    flex: 1,
  },
  inputLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
    marginBottom: 4,
  },
  numInput: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 14,
    fontWeight: '700',
    color: '#0f172a',
    textAlign: 'center',
  },
  calcResultBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: 12,
    padding: 14,
    marginTop: 12,
  },
  calcBigLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  calcBigValue: {
    fontSize: 26,
    fontWeight: '800',
    marginVertical: 2,
  },
  calcDetailLine: {
    fontSize: 11,
    color: '#475569',
  },
  calcAdviceTitle: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  calcAdviceValue: {
    fontSize: 16,
    fontWeight: '800',
    marginVertical: 2,
  },
  projectedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
  },
  projectedText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#0f172a',
  },
  resetLink: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0a4d36',
  },
});

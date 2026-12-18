import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  TextInput,
  ActivityIndicator,
  Alert,
  SafeAreaView,
  Platform,
  Share,
  Modal,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import * as Haptics from 'expo-haptics';
import api, { uploadMultipart, appendFileToFormData, showNotice } from '../api/client';
import { PortalBottomNav } from '../components/PortalBottomNav';

export const HodTimetableManagerScreen = ({
  onBack,
  onTabChange,
  activeTab = 'timetable',
  initialMode = 'timetable',
}) => {
  const [managerMode, setManagerMode] = useState(initialMode);
  const [versions, setVersions] = useState([]);
  const [loadingVersions, setLoadingVersions] = useState(true);
  const [selectedFile, setSelectedFile] = useState(null);
  const [versionCode, setVersionCode] = useState('v1.0');
  const [versionLabel, setVersionLabel] = useState('Current Semester Timetable');
  const [submitting, setSubmitting] = useState(false);
  const [importResult, setImportResult] = useState(null);
  const [showManualPaste, setShowManualPaste] = useState(false);
  const [pastedText, setPastedText] = useState('');

  // Archive Viewer Modal State (View + Download any uploaded timetable)
  const [archiveModalVisible, setArchiveModalVisible] = useState(false);
  const [archiveDetail, setArchiveDetail] = useState(null);
  const [loadingArchiveDetail, setLoadingArchiveDetail] = useState(false);
  const [archiveDayFilter, setArchiveDayFilter] = useState('ALL');
  const [archiveQuery, setArchiveQuery] = useState('');
  const [expandedSlotId, setExpandedSlotId] = useState(null);

  // Student Roster Enrollment State (HOD / Admin)
  const [sections, setSections] = useState([]);
  const [loadingSections, setLoadingSections] = useState(false);
  const [targetSectionId, setTargetSectionId] = useState('');
  const [studentClass, setStudentClass] = useState('');
  const [studentSemester, setStudentSemester] = useState('');
  const [studentSection, setStudentSection] = useState('');
  const [studentSession, setStudentSession] = useState('2026-2027');
  const [studentFile, setStudentFile] = useState(null);
  const [studentPasteText, setStudentPasteText] = useState('');
  const [showStudentPaste, setShowStudentPaste] = useState(false);
  const [submittingStudents, setSubmittingStudents] = useState(false);
  const [studentImportResult, setStudentImportResult] = useState(null);

  useEffect(() => {
    setManagerMode(initialMode);
  }, [initialMode]);

  const fetchVersions = async () => {
    try {
      setLoadingVersions(true);
      const res = await api.get('/admin/timetable/versions');
      if (res.data?.success) {
        const list = res.data.versions || [];
        setVersions(list);
        // Suggest next version number automatically if current version already exists
        const maxVer = list.reduce((max, item) => {
          const m = String(item.versionCode || '').match(/v?(\d+)/i);
          return m ? Math.max(max, parseInt(m[1], 10)) : max;
        }, 1);
        setVersionCode(`v${maxVer + 1}.0`);
      }
    } catch (_) {
      setVersions([]);
    } finally {
      setLoadingVersions(false);
    }
  };

  const fetchSections = async () => {
    try {
      setLoadingSections(true);
      const res = await api.get('/admin/sections');
      if (res.data?.success) {
        setSections(res.data.sections || []);
      }
    } catch (_) {
    } finally {
      setLoadingSections(false);
    }
  };

  useEffect(() => {
    fetchVersions();
    fetchSections();
  }, []);

  const handleSelectSectionChip = (sec) => {
    try {
      Haptics.selectionAsync();
    } catch (_) {}
    if (!sec) {
      setTargetSectionId('');
      setStudentClass('');
      setStudentSemester('');
      setStudentSection('');
      return;
    }
    setTargetSectionId(sec.id);
    setStudentClass(sec.departmentCode ? `BS.${sec.departmentCode}` : '');
    setStudentSemester(String(sec.semester || '1'));
    setStudentSection(sec.name || '');
    setStudentSession(sec.academicYear || '2026-2027');
  };

  const handlePickStudentFile = async () => {
    try {
      try {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      } catch (_) {}

      const result = await DocumentPicker.getDocumentAsync({
        type: [
          'text/csv',
          'text/comma-separated-values',
          'application/csv',
          'application/pdf',
          'application/msword',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'text/plain',
          '*/*',
        ],
        copyToCacheDirectory: true,
      });

      if (!result.canceled && result.assets && result.assets.length > 0) {
        setStudentFile(result.assets[0]);
      }
    } catch (err) {
      Alert.alert('File Picker Error', 'Could not open file picker: ' + err.message);
    }
  };

  const inferMimeType = (file) => {
    if (file?.mimeType && file.mimeType !== 'application/octet-stream') return file.mimeType;
    const ext = (file?.name || '').split('.').pop().toLowerCase();
    if (ext === 'pdf') return 'application/pdf';
    if (ext === 'xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    if (ext === 'xls') return 'application/vnd.ms-excel';
    if (ext === 'docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (ext === 'doc') return 'application/msword';
    if (ext === 'csv') return 'text/csv';
    if (ext === 'txt') return 'text/plain';
    return 'application/octet-stream';
  };

  const handleImportStudents = async () => {
    if (!studentFile && !studentPasteText.trim()) {
      Alert.alert(
        'Student File Required',
        'Please select a Student List file (.csv, .pdf, .doc, .docx, .txt) or paste student Roll Numbers and Names.'
      );
      return;
    }

    setSubmittingStudents(true);
    setStudentImportResult(null);

    try {
      let res;
      if (studentFile) {
        const formData = new FormData();
        await appendFileToFormData(formData, 'file', studentFile, 'students.csv', inferMimeType(studentFile));
        if (targetSectionId) formData.append('targetSectionId', targetSectionId);
        if (studentClass.trim()) formData.append('className', studentClass.trim());
        if (studentSemester.trim()) formData.append('semester', studentSemester.trim());
        if (studentSection.trim()) formData.append('sectionName', studentSection.trim());
        if (studentSession.trim()) formData.append('session', studentSession.trim());
        if (studentPasteText.trim()) formData.append('rawText', studentPasteText.trim());

        res = await uploadMultipart('/admin/students/import', formData, 60000);
      } else {
        res = await api.post('/admin/students/import', {
          targetSectionId: targetSectionId || '',
          className: studentClass.trim(),
          semester: studentSemester.trim(),
          sectionName: studentSection.trim(),
          session: studentSession.trim(),
          rawText: studentPasteText.trim(),
        });
      }

      if (res.data?.success) {
        try {
          await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        } catch (_) {}

        setStudentImportResult(res.data);
        const linkedCount = (res.data.linkedSections || []).reduce(
          (total, section) => total + (section.activeTimetableSlots || 0),
          0
        );
        showNotice(
          'Students Added to Classes!',
          `${res.data.enrolledCount} students enrolled into ${res.data.resolvedSection} (Semester ${res.data.resolvedSemester}, ${res.data.resolvedSession}).\n\n` +
            (linkedCount > 0
              ? `Synced with ${linkedCount} active timetable class slots.`
              : 'No active timetable slots matched this section. Select the timetable section before importing.')
        );
        setStudentFile(null);
        setStudentPasteText('');
        fetchSections();
      }
    } catch (err) {
      try {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      } catch (_) {}
      showNotice('Student Import Failed', err.response?.data?.message || err.message);
    } finally {
      setSubmittingStudents(false);
    }
  };

  const handlePickDocument = async () => {
    try {
      try {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      } catch (_) {}

      const result = await DocumentPicker.getDocumentAsync({
        type: [
          'text/csv',
          'text/comma-separated-values',
          'application/csv',
          'application/pdf',
          'application/msword',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          '*/*',
        ],
        copyToCacheDirectory: true,
      });

      if (!result.canceled && result.assets && result.assets.length > 0) {
        const file = result.assets[0];
        setSelectedFile(file);

        // Derive clean version label from file name
        const cleanName = file.name.replace(/\.[^/.]+$/, '').replace(/[-_]/g, ' ');
        if (!versionLabel || versionLabel === 'Spring 2026 Semester Timetable') {
          setVersionLabel(`Official Timetable - ${cleanName}`);
        }
      }
    } catch (err) {
      Alert.alert('File Picker Error', 'Could not open file picker: ' + err.message);
    }
  };

  const handleImplementTimetable = async () => {
    // Check if either a file is picked OR text was pasted
    if (!selectedFile && !pastedText.trim()) {
      Alert.alert(
        'Timetable Required',
        'Please select a Timetable file (.csv, .pdf, .doc, .docx) from your phone or paste timetable data.'
      );
      return;
    }

    setSubmitting(true);
    setImportResult(null);

    try {
      let res;
      if (selectedFile) {
        // Upload chosen file via native multipart/form-data helper
        const formData = new FormData();
        await appendFileToFormData(formData, 'file', selectedFile, 'timetable.csv', inferMimeType(selectedFile));
        formData.append('versionCode', versionCode.trim() || 'v2.0');
        formData.append('versionLabel', versionLabel.trim() || 'New Timetable');
        formData.append('archivePrevious', 'true');

        res = await uploadMultipart('/admin/import/timetable', formData, 60000);
      } else {
        // Manual paste fallback
        res = await api.post('/admin/timetable/paste-import', {
          rawText: pastedText.trim(),
          versionName: versionCode.trim() || 'v2.0',
          versionLabel: versionLabel.trim(),
          archivePrevious: true,
        });
      }

      if (res.data?.success) {
        try {
          await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        } catch (_) {}

        setImportResult(res.data);
        const importedCount = res.data.result?.imported || res.data.importedCount || 'All';
        showNotice(
          'Timetable Implemented!',
          `New timetable (${versionCode}) is now LIVE across the university.\n\n${importedCount} class slots activated and teachers updated automatically.\n\nAll previous attendance records remain 100% safe in archive.`
        );
        setSelectedFile(null);
        setPastedText('');
        fetchVersions();
        fetchSections();
      }
    } catch (err) {
      try {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      } catch (_) {}
      showNotice('Import Failed', err.response?.data?.message || err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const formatShortDate = (iso) => {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    } catch (_) {
      return String(iso).slice(0, 10);
    }
  };

  const handleOpenVersionArchive = async (ver) => {
    try {
      Haptics.selectionAsync();
    } catch (_) {}
    setArchiveModalVisible(true);
    setLoadingArchiveDetail(true);
    setArchiveDetail(null);
    setArchiveDayFilter('ALL');
    setArchiveQuery('');
    setExpandedSlotId(null);
    try {
      const res = await api.get(
        `/admin/timetable/versions/${encodeURIComponent(ver.versionCode)}/details`
      );
      if (res.data?.success) {
        setArchiveDetail(res.data);
      }
    } catch (err) {
      showNotice(
        'Load Failed',
        err.response?.data?.message || err.message || 'Could not load timetable details.'
      );
      setArchiveModalVisible(false);
    } finally {
      setLoadingArchiveDetail(false);
    }
  };

  const handleExportVersion = async (ver) => {
    try {
      const res = await api.get(
        `/admin/timetable/versions/${encodeURIComponent(ver.versionCode)}/export-csv`,
        { responseType: 'text' }
      );
      const csvText = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);

      if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof document !== 'undefined') {
        const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.setAttribute('download', `Timetable_${ver.versionCode}_Archive.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        showNotice('Archive Exported', `Downloaded ${ver.versionCode} complete slots & attendance CSV.`);
        return;
      }

      await Share.share({
        title: `Timetable ${ver.versionCode} Archive`,
        message: csvText,
      });
    } catch (err) {
      showNotice('Export Failed', err.response?.data?.message || err.message || 'Could not export version CSV.');
    }
  };

  const formatFileSize = (bytes) => {
    if (!bytes) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const getFileIcon = (name = '') => {
    const ext = name.split('.').pop().toLowerCase();
    if (ext === 'pdf') return 'document-text';
    if (ext === 'csv') return 'grid-outline';
    if (ext === 'doc' || ext === 'docx') return 'reader-outline';
    return 'document-attach-outline';
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      {/* Green Header */}
      <View style={styles.header}>
        <Text style={{ fontSize: 15, fontWeight: '800', color: '#fde68a' }}>Department of Physics</Text>
        <Text style={styles.headerSub}>University of Sahiwal · Administration</Text>
        <Text style={styles.headerTitle}>
          {managerMode === 'students'
            ? 'Class student enrollment'
            : managerMode === 'archives'
            ? 'All uploaded timetables'
            : 'Timetable engine & versions'}
        </Text>
        <Text style={styles.headerNote}>
          {managerMode === 'students'
            ? 'Upload student lists (CSV, PDF, DOC) with Class, Semester & Section — automatically synced to teacher rosters.'
            : managerMode === 'archives'
            ? 'Tap any uploaded timetable to inspect every class, session & student attendance or download full CSV.'
            : 'Upload timetable file (PDF, CSV, DOC) to update all teacher schedules and safely archive past data.'}
        </Text>

        {/* Segmented Switcher: Upload | Archives | Students */}
        <View style={styles.modeSwitchBar}>
          <TouchableOpacity
            style={[styles.modeTab, managerMode === 'timetable' && styles.modeTabActive]}
            onPress={() => setManagerMode('timetable')}
            activeOpacity={0.85}
          >
            <Ionicons
              name="layers-outline"
              size={14}
              color={managerMode === 'timetable' ? '#0a4d36' : 'rgba(255,255,255,0.85)'}
              style={{ marginRight: 4 }}
            />
            <Text style={[styles.modeTabText, managerMode === 'timetable' && styles.modeTabTextActive]}>
              Upload
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.modeTab, managerMode === 'archives' && styles.modeTabActive]}
            onPress={() => {
              setManagerMode('archives');
              fetchVersions();
            }}
            activeOpacity={0.85}
          >
            <Ionicons
              name="archive-outline"
              size={14}
              color={managerMode === 'archives' ? '#0a4d36' : 'rgba(255,255,255,0.85)'}
              style={{ marginRight: 4 }}
            />
            <Text style={[styles.modeTabText, managerMode === 'archives' && styles.modeTabTextActive]}>
              Archives ({versions.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.modeTab, managerMode === 'students' && styles.modeTabActive]}
            onPress={() => setManagerMode('students')}
            activeOpacity={0.85}
          >
            <Ionicons
              name="school-outline"
              size={14}
              color={managerMode === 'students' ? '#0a4d36' : 'rgba(255,255,255,0.85)'}
              style={{ marginRight: 4 }}
            />
            <Text style={[styles.modeTabText, managerMode === 'students' && styles.modeTabTextActive]}>
              Students
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      <ScrollView style={styles.body} contentContainerStyle={styles.scrollPadding}>
        {managerMode === 'archives' ? (
          <View style={styles.versionCard}>
            <View style={styles.versionCardHeader}>
              <Ionicons name="folder-open-outline" size={18} color="#0a4d36" style={{ marginRight: 6 }} />
              <Text style={styles.versionCardTitle}>All Uploaded Timetables ({versions.length})</Text>
            </View>
            <Text style={styles.versionCardSub}>
              Tap any timetable to inspect all scheduled classes, attendance sessions &amp; student logs, or download CSV directly.
            </Text>

            {loadingVersions ? (
              <ActivityIndicator color="#0a4d36" style={{ marginVertical: 16 }} />
            ) : versions.length === 0 ? (
              <Text style={styles.versionSlotText}>
                No timetables uploaded yet. Switch to Upload to import your first timetable.
              </Text>
            ) : (
              versions.map((ver) => (
                <TouchableOpacity
                  key={ver.versionCode}
                  style={[
                    styles.versionItem,
                    ver.isActive ? styles.versionItemActive : styles.versionItemArchived,
                  ]}
                  onPress={() => handleOpenVersionArchive(ver)}
                  activeOpacity={0.82}
                >
                  <View style={styles.versionItemLeft}>
                    <View
                      style={[
                        styles.versionBadge,
                        ver.isActive ? styles.badgeActive : styles.badgeArchived,
                      ]}
                    >
                      <Text
                        style={[
                          styles.versionBadgeText,
                          ver.isActive ? styles.textActive : styles.textArchived,
                        ]}
                      >
                        {ver.isActive ? '🟢 ACTIVE' : '📁 ARCHIVED'}
                      </Text>
                    </View>
                    <View style={{ marginLeft: 10, flex: 1 }}>
                      <Text style={styles.versionLabelText}>{ver.label}</Text>
                      <Text style={styles.versionSlotText}>
                        {ver.versionCode} · {ver.slotCount} Slots · {ver.sessionCount ?? 0} Sessions Saved
                      </Text>
                      <Text style={styles.versionDurationText}>
                        {ver.durationLabel || (ver.isActive ? 'Active' : 'Archived')} ({formatShortDate(ver.activeFrom)} → {ver.isActive ? 'Present' : formatShortDate(ver.activeUntil || ver.lastSessionDate)})
                      </Text>
                    </View>
                  </View>

                  <View style={{ alignItems: 'flex-end', gap: 6 }}>
                    <TouchableOpacity
                      style={styles.versionViewBtn}
                      onPress={() => handleOpenVersionArchive(ver)}
                      activeOpacity={0.85}
                    >
                      <Ionicons name="eye-outline" size={13} color="#ffffff" style={{ marginRight: 4 }} />
                      <Text style={styles.versionViewBtnText}>View</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.versionExportBtn}
                      onPress={() => handleExportVersion(ver)}
                      activeOpacity={0.85}
                    >
                      <Ionicons name="download-outline" size={13} color="#0a4d36" style={{ marginRight: 4 }} />
                      <Text style={styles.versionExportBtnText}>CSV</Text>
                    </TouchableOpacity>
                  </View>
                </TouchableOpacity>
              ))
            )}
          </View>
        ) : managerMode === 'students' ? (
          <>
            {/* Active Timetable Classes Quick-Link Card */}
            <View style={styles.versionCard}>
              <View style={styles.versionCardHeader}>
                <Ionicons name="link-outline" size={18} color="#0a4d36" style={{ marginRight: 6 }} />
                <Text style={styles.versionCardTitle}>Target Timetable Class / Section</Text>
              </View>
              <Text style={styles.versionCardSub}>
                Select an existing timetable section below OR leave on Auto-Detect if Class, Semester &amp; Section are written at the top of your file.
              </Text>

              {loadingSections ? (
                <ActivityIndicator color="#0a4d36" style={{ marginVertical: 8 }} />
              ) : (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 4 }}>
                  <TouchableOpacity
                    style={[styles.sectionChip, !targetSectionId && styles.sectionChipActive]}
                    onPress={() => handleSelectSectionChip(null)}
                  >
                    <Text style={[styles.sectionChipText, !targetSectionId && styles.sectionChipTextActive]}>
                      ✨ Auto-Detect / Custom
                    </Text>
                  </TouchableOpacity>

                  {sections.map((sec) => {
                    const selected = targetSectionId === sec.id;
                    return (
                      <TouchableOpacity
                        key={sec.id}
                        style={[styles.sectionChip, selected && styles.sectionChipActive]}
                        onPress={() => handleSelectSectionChip(sec)}
                      >
                        <Text style={[styles.sectionChipText, selected && styles.sectionChipTextActive]}>
                          {sec.name} · {sec.studentCount} students ({sec.activeSlotsCount} classes)
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              )}
            </View>

            {/* Student File Upload & Metadata Card */}
            <View style={styles.importCard}>
              <View style={styles.importHeaderRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.importTitle}>Upload Class Student List</Text>
                  <Text style={styles.importSub}>
                    CSV, PDF, Word (.doc/.docx), or Text file with Roll No &amp; Name.
                  </Text>
                </View>
              </View>

              {/* Class, Semester, Section, Session Header Inputs */}
              <View style={styles.versionInputsRow}>
                <View style={{ flex: 1.4, marginRight: 8 }}>
                  <Text style={styles.inputLabel}>Class / Program</Text>
                  <TextInput
                    style={styles.textInputSmall}
                    value={studentClass}
                    onChangeText={(t) => {
                      setStudentClass(t);
                      setTargetSectionId('');
                    }}
                    placeholder="BS Physics / BSCS"
                    placeholderTextColor="#94a3b8"
                  />
                </View>
                <View style={{ flex: 0.8 }}>
                  <Text style={styles.inputLabel}>Semester</Text>
                  <TextInput
                    style={styles.textInputSmall}
                    value={studentSemester}
                    onChangeText={(t) => {
                      setStudentSemester(t);
                      setTargetSectionId('');
                    }}
                    placeholder="1"
                    keyboardType="numeric"
                    placeholderTextColor="#94a3b8"
                  />
                </View>
              </View>

              <View style={styles.versionInputsRow}>
                <View style={{ flex: 1.2, marginRight: 8 }}>
                  <Text style={styles.inputLabel}>Section (e.g. A or BS.PHY1-A)</Text>
                  <TextInput
                    style={styles.textInputSmall}
                    value={studentSection}
                    onChangeText={(t) => {
                      setStudentSection(t);
                      setTargetSectionId('');
                    }}
                    placeholder="BS.PHY1-A"
                    placeholderTextColor="#94a3b8"
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Session</Text>
                  <TextInput
                    style={styles.textInputSmall}
                    value={studentSession}
                    onChangeText={setStudentSession}
                    placeholder="2026-2027"
                    placeholderTextColor="#94a3b8"
                  />
                </View>
              </View>

              {/* Student File Picker */}
              {!studentFile ? (
                <TouchableOpacity
                  style={styles.dropZone}
                  onPress={handlePickStudentFile}
                  activeOpacity={0.82}
                >
                  <View style={styles.dropZoneIconWrap}>
                    <Ionicons name="people-circle-outline" size={34} color="#0a4d36" />
                  </View>
                  <Text style={styles.dropZoneTitle}>Select Student List File</Text>
                  <Text style={styles.dropZoneSub}>
                    Tap to upload .csv, .pdf, .doc, .docx, or .txt containing Roll No &amp; Student Name
                  </Text>
                  <View style={styles.browsePill}>
                    <Ionicons name="folder-open-outline" size={15} color="#0a4d36" style={{ marginRight: 6 }} />
                    <Text style={styles.browsePillText}>Browse Student File</Text>
                  </View>
                </TouchableOpacity>
              ) : (
                <View style={styles.selectedFileCard}>
                  <View style={styles.fileIconBox}>
                    <Ionicons name={getFileIcon(studentFile.name)} size={28} color="#0a4d36" />
                  </View>
                  <View style={{ flex: 1, marginLeft: 12 }}>
                    <Text style={styles.selectedFileName} numberOfLines={1}>
                      {studentFile.name}
                    </Text>
                    <View style={styles.fileMetaRow}>
                      <View style={styles.fileExtBadge}>
                        <Text style={styles.fileExtBadgeText}>
                          {(studentFile.name.split('.').pop() || 'FILE').toUpperCase()}
                        </Text>
                      </View>
                      <Text style={styles.fileSizeText}>{formatFileSize(studentFile.size)}</Text>
                      <View style={styles.readyBadge}>
                        <Ionicons name="checkmark-circle" size={13} color="#059669" style={{ marginRight: 3 }} />
                        <Text style={styles.readyBadgeText}>Ready</Text>
                      </View>
                    </View>
                  </View>
                  <TouchableOpacity style={styles.changeFileBtn} onPress={() => setStudentFile(null)}>
                    <Ionicons name="close-circle" size={22} color="#94a3b8" />
                  </TouchableOpacity>
                </View>
              )}

              {/* Optional Collapsible Manual Student Paste */}
              <TouchableOpacity
                style={styles.togglePasteRow}
                onPress={() => setShowStudentPaste(!showStudentPaste)}
                activeOpacity={0.7}
              >
                <Ionicons
                  name={showStudentPaste ? 'chevron-up' : 'chevron-down'}
                  size={15}
                  color="#64748b"
                  style={{ marginRight: 6 }}
                />
                <Text style={styles.togglePasteText}>
                  {showStudentPaste ? 'Hide manual student paste' : 'Or paste Roll No & Student Names manually'}
                </Text>
              </TouchableOpacity>

              {showStudentPaste && (
                <View style={{ marginTop: 6 }}>
                  <TextInput
                    style={styles.pasteTextArea}
                    value={studentPasteText}
                    onChangeText={setStudentPasteText}
                    placeholder={'Roll No, Student Name\nBS-26-001, Student Name'}
                    placeholderTextColor="#94a3b8"
                    multiline
                    numberOfLines={6}
                  />
                </View>
              )}

              <TouchableOpacity
                style={[
                  styles.implementBtn,
                  !studentFile && !studentPasteText.trim() && styles.implementBtnDisabled,
                ]}
                onPress={handleImportStudents}
                disabled={submittingStudents || (!studentFile && !studentPasteText.trim())}
                activeOpacity={0.88}
              >
                {submittingStudents ? (
                  <ActivityIndicator color="#0a4d36" size="small" />
                ) : (
                  <>
                    <Ionicons name="person-add-outline" size={18} color="#0a4d36" style={{ marginRight: 8 }} />
                    <Text style={styles.implementBtnText}>Upload &amp; Add Students to Classes</Text>
                  </>
                )}
              </TouchableOpacity>

              {studentImportResult && (
                <View style={styles.resultBox}>
                  <Ionicons name="checkmark-circle" size={18} color="#059669" style={{ marginRight: 6 }} />
                  <Text style={styles.resultText}>{studentImportResult.message}</Text>
                </View>
              )}
            </View>
          </>
        ) : (
          <>
        {/* Version History & Distinction Card */}
        <View style={styles.versionCard}>
          <View style={styles.versionCardHeader}>
            <Ionicons name="git-branch-outline" size={18} color="#0a4d36" style={{ marginRight: 6 }} />
            <Text style={styles.versionCardTitle}>Timetable Versions &amp; Archive</Text>
          </View>

          <Text style={styles.versionCardSub}>
            Distinction badges indicate whether attendance records belong to the active or archived timetable.
          </Text>

          {loadingVersions ? (
            <ActivityIndicator color="#0a4d36" style={{ marginVertical: 10 }} />
          ) : versions.length === 0 ? (
            <Text style={styles.versionSlotText}>
              No timetable versions uploaded yet. Upload your first timetable file below.
            </Text>
          ) : (
            versions.map((ver) => (
              <TouchableOpacity
                key={ver.versionCode}
                style={[
                  styles.versionItem,
                  ver.isActive ? styles.versionItemActive : styles.versionItemArchived,
                ]}
                onPress={() => handleOpenVersionArchive(ver)}
                activeOpacity={0.82}
              >
                <View style={styles.versionItemLeft}>
                  <View
                    style={[
                      styles.versionBadge,
                      ver.isActive ? styles.badgeActive : styles.badgeArchived,
                    ]}
                  >
                    <Text
                      style={[
                        styles.versionBadgeText,
                        ver.isActive ? styles.textActive : styles.textArchived,
                      ]}
                    >
                      {ver.isActive ? '🟢 ACTIVE' : '📁 ARCHIVED'}
                    </Text>
                  </View>
                  <View style={{ marginLeft: 10, flex: 1 }}>
                    <Text style={styles.versionLabelText}>{ver.label}</Text>
                    <Text style={styles.versionSlotText}>
                      {ver.versionCode} · {ver.slotCount} Slots · {ver.sessionCount ?? 0} Attendance Sessions
                    </Text>
                    <Text style={styles.versionDurationText}>
                      {ver.durationLabel || (ver.isActive ? 'Active' : 'Archived')} ({formatShortDate(ver.activeFrom)} → {ver.isActive ? 'Present' : formatShortDate(ver.activeUntil || ver.lastSessionDate)})
                    </Text>
                  </View>
                </View>

                <TouchableOpacity
                  style={styles.versionExportBtn}
                  onPress={() => handleExportVersion(ver)}
                  activeOpacity={0.85}
                >
                  <Ionicons name="download-outline" size={14} color="#0a4d36" style={{ marginRight: 4 }} />
                  <Text style={styles.versionExportBtnText}>CSV</Text>
                </TouchableOpacity>
              </TouchableOpacity>
            ))
          )}

          <View style={styles.safetyGuaranteeRow}>
            <Ionicons name="shield-checkmark" size={15} color="#059669" style={{ marginRight: 6 }} />
            <Text style={styles.safetyGuaranteeText}>
              Old attendance data is permanently protected and linked to archived version tags.
            </Text>
          </View>
        </View>

        {/* Timetable File Upload Card */}
        <View style={styles.importCard}>
          <View style={styles.importHeaderRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.importTitle}>Upload New Timetable</Text>
              <Text style={styles.importSub}>
                Select CSV, PDF, or Word DOC file from your device.
              </Text>
            </View>
          </View>

          {/* Primary File Picker Box */}
          {!selectedFile ? (
            <TouchableOpacity
              style={styles.dropZone}
              onPress={handlePickDocument}
              activeOpacity={0.82}
            >
              <View style={styles.dropZoneIconWrap}>
                <Ionicons name="cloud-upload-outline" size={32} color="#0a4d36" />
              </View>
              <Text style={styles.dropZoneTitle}>Select Timetable File</Text>
              <Text style={styles.dropZoneSub}>
                Tap to pick .csv, .pdf, .doc, or .docx file directly from device storage
              </Text>
              <View style={styles.browsePill}>
                <Ionicons name="folder-open-outline" size={15} color="#0a4d36" style={{ marginRight: 6 }} />
                <Text style={styles.browsePillText}>Browse Files</Text>
              </View>
            </TouchableOpacity>
          ) : (
            <View style={styles.selectedFileCard}>
              <View style={styles.fileIconBox}>
                <Ionicons name={getFileIcon(selectedFile.name)} size={28} color="#0a4d36" />
              </View>
              <View style={{ flex: 1, marginLeft: 12 }}>
                <Text style={styles.selectedFileName} numberOfLines={1}>
                  {selectedFile.name}
                </Text>
                <View style={styles.fileMetaRow}>
                  <View style={styles.fileExtBadge}>
                    <Text style={styles.fileExtBadgeText}>
                      {(selectedFile.name.split('.').pop() || 'FILE').toUpperCase()}
                    </Text>
                  </View>
                  <Text style={styles.fileSizeText}>
                    {formatFileSize(selectedFile.size)}
                  </Text>
                  <View style={styles.readyBadge}>
                    <Ionicons name="checkmark-circle" size={13} color="#059669" style={{ marginRight: 3 }} />
                    <Text style={styles.readyBadgeText}>Ready to upload</Text>
                  </View>
                </View>
              </View>

              <TouchableOpacity
                style={styles.changeFileBtn}
                onPress={() => setSelectedFile(null)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons name="close-circle" size={22} color="#94a3b8" />
              </TouchableOpacity>
            </View>
          )}

          {/* Version Inputs Row */}
          <View style={styles.versionInputsRow}>
            <View style={{ flex: 1, marginRight: 8 }}>
              <Text style={styles.inputLabel}>Version Code</Text>
              <TextInput
                style={styles.textInputSmall}
                value={versionCode}
                onChangeText={setVersionCode}
                placeholder="v2.0"
                placeholderTextColor="#94a3b8"
              />
            </View>
            <View style={{ flex: 2 }}>
              <Text style={styles.inputLabel}>Version Label</Text>
              <TextInput
                style={styles.textInputSmall}
                value={versionLabel}
                onChangeText={setVersionLabel}
                placeholder="Spring 2026 Timetable"
                placeholderTextColor="#94a3b8"
              />
            </View>
          </View>

          {/* Optional Collapsible Manual Paste */}
          <TouchableOpacity
            style={styles.togglePasteRow}
            onPress={() => setShowManualPaste(!showManualPaste)}
            activeOpacity={0.7}
          >
            <Ionicons
              name={showManualPaste ? 'chevron-up' : 'chevron-down'}
              size={15}
              color="#64748b"
              style={{ marginRight: 6 }}
            />
            <Text style={styles.togglePasteText}>
              {showManualPaste ? 'Hide manual text paste' : 'Or paste CSV / text manually'}
            </Text>
          </TouchableOpacity>

          {showManualPaste && (
            <View style={{ marginTop: 8 }}>
              <Text style={styles.inputLabel}>Paste CSV Lines</Text>
              <TextInput
                style={styles.pasteTextArea}
                value={pastedText}
                onChangeText={setPastedText}
                placeholder={`Day,StartTime,EndTime,CourseCode,CourseTitle,Section,TeacherName,Room\nMONDAY,08:00,09:00,PHY-101,Mechanics,BS.PHY1-A,Dr. Farooq Aziz,4.1.4`}
                placeholderTextColor="#94a3b8"
                multiline
                numberOfLines={6}
              />
            </View>
          )}

          {/* Upload Button */}
          <TouchableOpacity
            style={[
              styles.implementBtn,
              !selectedFile && !pastedText.trim() && styles.implementBtnDisabled,
            ]}
            onPress={handleImplementTimetable}
            disabled={submitting || (!selectedFile && !pastedText.trim())}
            activeOpacity={0.88}
          >
            {submitting ? (
              <ActivityIndicator color="#0a4d36" size="small" />
            ) : (
              <>
                <Ionicons name="rocket-outline" size={18} color="#0a4d36" style={{ marginRight: 8 }} />
                <Text style={styles.implementBtnText}>
                  Upload &amp; Implement New Timetable
                </Text>
              </>
            )}
          </TouchableOpacity>

          {/* Result Banner */}
          {importResult && (
            <View style={styles.resultBox}>
              <Ionicons name="checkmark-circle" size={18} color="#059669" style={{ marginRight: 6 }} />
              <Text style={styles.resultText}>
                {importResult.message || 'Timetable uploaded and activated successfully.'}
              </Text>
            </View>
          )}
        </View>
          </>
        )}
      </ScrollView>

      <PortalBottomNav variant="hod" activeTab={activeTab} onTabChange={onTabChange} />

      {/* Full Timetable Archive Viewer & Download Modal */}
      <Modal
        visible={archiveModalVisible}
        animationType="slide"
        onRequestClose={() => setArchiveModalVisible(false)}
      >
        <SafeAreaView style={styles.modalSafe}>
          <View style={styles.modalHeader}>
            <TouchableOpacity
              style={styles.modalBackBtn}
              onPress={() => setArchiveModalVisible(false)}
              activeOpacity={0.8}
            >
              <Ionicons name="arrow-back" size={18} color="#ffffff" style={{ marginRight: 6 }} />
              <Text style={styles.modalBackText}>Back</Text>
            </TouchableOpacity>

            <Text style={styles.modalTitle} numberOfLines={1}>
              {archiveDetail?.version?.label || 'Timetable Archive'}
            </Text>
            <Text style={styles.modalMeta}>
              {archiveDetail?.version
                ? `${archiveDetail.version.versionCode} · ${archiveDetail.version.durationLabel} (${formatShortDate(archiveDetail.version.activeFrom)} → ${archiveDetail.version.isActive ? 'Present' : formatShortDate(archiveDetail.version.activeUntil)})`
                : 'Loading timetable archive...'}
            </Text>
          </View>

          {loadingArchiveDetail ? (
            <View style={styles.modalCenter}>
              <ActivityIndicator size="large" color="#0a4d36" />
              <Text style={{ color: '#475569', marginTop: 10 }}>Loading slots &amp; attendance records...</Text>
            </View>
          ) : archiveDetail ? (
            <ScrollView style={styles.modalBody} contentContainerStyle={{ padding: 16, paddingBottom: 32 }}>
              {/* Prominent Download CSV Button */}
              <TouchableOpacity
                style={styles.modalDownloadBtn}
                onPress={() => handleExportVersion(archiveDetail.version)}
                activeOpacity={0.85}
              >
                <Ionicons name="download-outline" size={18} color="#0a4d36" style={{ marginRight: 8 }} />
                <Text style={styles.modalDownloadText}>
                  Download Complete Timetable &amp; Attendance CSV
                </Text>
              </TouchableOpacity>

              {/* Summary KPI Grid */}
              <View style={styles.archiveKpiRow}>
                <View style={styles.archiveKpiBox}>
                  <Text style={styles.archiveKpiNum}>{archiveDetail.version.totalSlots}</Text>
                  <Text style={styles.archiveKpiLbl}>Slots</Text>
                </View>
                <View style={styles.archiveKpiBox}>
                  <Text style={styles.archiveKpiNum}>{archiveDetail.version.totalSessions}</Text>
                  <Text style={styles.archiveKpiLbl}>Sessions</Text>
                </View>
                <View style={styles.archiveKpiBox}>
                  <Text style={[styles.archiveKpiNum, { color: '#047857' }]}>
                    {archiveDetail.version.totalPresent}
                  </Text>
                  <Text style={styles.archiveKpiLbl}>Present</Text>
                </View>
                <View style={styles.archiveKpiBox}>
                  <Text style={[styles.archiveKpiNum, { color: '#dc2626' }]}>
                    {archiveDetail.version.totalAbsent}
                  </Text>
                  <Text style={styles.archiveKpiLbl}>Absent</Text>
                </View>
                <View style={styles.archiveKpiBox}>
                  <Text style={[styles.archiveKpiNum, { color: '#0a4d36' }]}>
                    {archiveDetail.version.overallPercentage}%
                  </Text>
                  <Text style={styles.archiveKpiLbl}>Avg %</Text>
                </View>
              </View>

              {/* Search & Day Filters */}
              <TextInput
                style={styles.archiveSearchInput}
                value={archiveQuery}
                onChangeText={setArchiveQuery}
                placeholder="Filter by teacher, course, section, or room..."
                placeholderTextColor="#94a3b8"
              />

              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={{ marginBottom: 12 }}
                contentContainerStyle={{ gap: 6 }}
              >
                {['ALL', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'].map((d) => (
                  <TouchableOpacity
                    key={d}
                    style={[styles.dayChip, archiveDayFilter === d && styles.dayChipActive]}
                    onPress={() => setArchiveDayFilter(d)}
                  >
                    <Text style={[styles.dayChipText, archiveDayFilter === d && styles.dayChipTextActive]}>
                      {d === 'ALL' ? 'All Days' : d.slice(0, 3)}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>

              {/* Filtered Slots List */}
              {(archiveDetail.slots || [])
                .filter((s) => archiveDayFilter === 'ALL' || (s.dayOfWeek || '').toUpperCase() === archiveDayFilter)
                .filter((s) => {
                  const q = archiveQuery.trim().toLowerCase();
                  if (!q) return true;
                  return (
                    (s.courseCode || '').toLowerCase().includes(q) ||
                    (s.courseTitle || '').toLowerCase().includes(q) ||
                    (s.teacherName || '').toLowerCase().includes(q) ||
                    (s.sectionName || '').toLowerCase().includes(q) ||
                    (s.roomNumber || '').toLowerCase().includes(q)
                  );
                })
                .map((slot) => {
                  const isExpanded = expandedSlotId === slot.id;
                  return (
                    <View key={slot.id} style={styles.archiveSlotCard}>
                      <TouchableOpacity
                        onPress={() => setExpandedSlotId(isExpanded ? null : slot.id)}
                        activeOpacity={0.82}
                      >
                        <View style={styles.archiveSlotTop}>
                          <Text style={styles.archiveSlotDay}>
                            {slot.dayOfWeek} · {slot.startTime}–{slot.endTime}
                          </Text>
                          <Text style={styles.archiveSlotSessBadge}>
                            {slot.sessionsCount} Session{slot.sessionsCount === 1 ? '' : 's'}
                          </Text>
                        </View>
                        <Text style={styles.archiveSlotCourse}>
                          {slot.courseCode} · {slot.courseTitle}
                        </Text>
                        <Text style={styles.archiveSlotMeta}>
                          {slot.teacherName} · Sec {slot.sectionName} · Room {slot.roomNumber}
                        </Text>
                      </TouchableOpacity>

                      {isExpanded && (
                        <View style={styles.expandedBox}>
                          {slot.sessions.length === 0 ? (
                            <Text style={styles.emptySessText}>No attendance session marked for this slot yet.</Text>
                          ) : (
                            slot.sessions.map((sess) => (
                              <View key={sess.id} style={styles.sessRow}>
                                <View style={styles.sessHeaderRow}>
                                  <Text style={styles.sessDateText}>📅 {sess.date} ({sess.teacherStatus})</Text>
                                  <Text style={styles.sessStatsText}>
                                    {sess.presentCount}P · {sess.absentCount}A · {sess.lateCount}L
                                  </Text>
                                </View>
                                {sess.students.map((stu, idx) => (
                                  <Text key={idx} style={styles.stuLine}>
                                    • {stu.rollNumber} — {stu.fullName}: {stu.status}
                                  </Text>
                                ))}
                              </View>
                            ))
                          )}
                        </View>
                      )}
                    </View>
                  );
                })}
            </ScrollView>
          ) : null}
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
    lineHeight: 16,
  },
  modeSwitchBar: {
    flexDirection: 'row',
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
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
  modeTabActive: {
    backgroundColor: '#f2b737',
  },
  modeTabText: {
    fontSize: 12,
    fontWeight: '700',
    color: 'rgba(255, 255, 255, 0.88)',
  },
  modeTabTextActive: {
    color: '#0a4d36',
  },
  sectionChip: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 7,
    marginRight: 8,
  },
  sectionChipActive: {
    backgroundColor: '#e6f7ef',
    borderColor: '#0a4d36',
  },
  sectionChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  sectionChipTextActive: {
    color: '#0a4d36',
    fontWeight: '700',
  },
  body: {
    flex: 1,
    backgroundColor: '#f8fafc',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
  },
  scrollPadding: {
    padding: 20,
    paddingBottom: 30,
  },
  versionCard: {
    backgroundColor: '#ffffff',
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    marginBottom: 16,
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 5,
    elevation: 2,
  },
  versionCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 4,
  },
  versionCardTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0f172a',
  },
  versionCardSub: {
    fontSize: 12,
    color: '#64748b',
    marginBottom: 12,
    lineHeight: 16,
  },
  versionItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
    borderRadius: 12,
    marginBottom: 8,
    borderWidth: 1,
  },
  versionItemActive: {
    backgroundColor: '#f0fdf4',
    borderColor: '#86efac',
  },
  versionItemArchived: {
    backgroundColor: '#f8fafc',
    borderColor: '#e2e8f0',
  },
  versionItemLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  versionBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  badgeActive: {
    backgroundColor: '#dcfce7',
  },
  badgeArchived: {
    backgroundColor: '#f1f5f9',
  },
  versionBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  textActive: {
    color: '#15803d',
  },
  textArchived: {
    color: '#64748b',
  },
  versionLabelText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#0f172a',
    marginBottom: 2,
  },
  versionSlotText: {
    fontSize: 11,
    color: '#64748b',
  },
  versionDurationText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#0a4d36',
    marginTop: 2,
  },
  versionExportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#e6f7ef',
    borderWidth: 1,
    borderColor: '#86efac',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
    marginLeft: 8,
  },
  versionExportBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#0a4d36',
  },
  safetyGuaranteeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 8,
    backgroundColor: '#f0fdf4',
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#bbf7d0',
  },
  safetyGuaranteeText: {
    fontSize: 11,
    color: '#166534',
    flex: 1,
    lineHeight: 15,
  },
  importCard: {
    backgroundColor: '#ffffff',
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    marginBottom: 20,
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 5,
    elevation: 2,
  },
  importHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  importTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0f172a',
  },
  importSub: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
  },
  sampleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#e6f7ef',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#bbf7d0',
  },
  sampleBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#0a4d36',
  },
  dropZone: {
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: '#0a4d36',
    borderRadius: 14,
    backgroundColor: '#f6fbf8',
    padding: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  dropZoneIconWrap: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#e6f7ef',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  dropZoneTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0a4d36',
    marginBottom: 4,
  },
  dropZoneSub: {
    fontSize: 12,
    color: '#64748b',
    textAlign: 'center',
    marginBottom: 12,
    paddingHorizontal: 10,
    lineHeight: 16,
  },
  browsePill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#0a4d36',
  },
  browsePillText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0a4d36',
  },
  selectedFileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f0fdf4',
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: '#86efac',
    marginBottom: 14,
  },
  fileIconBox: {
    width: 44,
    height: 44,
    borderRadius: 10,
    backgroundColor: '#dcfce7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectedFileName: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
    marginBottom: 3,
  },
  fileMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  fileExtBadge: {
    backgroundColor: '#0a4d36',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    marginRight: 6,
  },
  fileExtBadgeText: {
    fontSize: 9,
    fontWeight: '700',
    color: '#ffffff',
  },
  fileSizeText: {
    fontSize: 11,
    color: '#64748b',
    marginRight: 8,
  },
  readyBadge: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  readyBadgeText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#059669',
  },
  changeFileBtn: {
    padding: 4,
  },
  versionInputsRow: {
    flexDirection: 'row',
    marginBottom: 10,
  },
  inputLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
    marginBottom: 5,
  },
  textInputSmall: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    color: '#0f172a',
  },
  togglePasteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    marginBottom: 6,
  },
  togglePasteText: {
    fontSize: 12,
    color: '#64748b',
    fontWeight: '600',
  },
  pasteTextArea: {
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    padding: 10,
    fontSize: 11,
    color: '#0f172a',
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
    height: 100,
    textAlignVertical: 'top',
    marginBottom: 10,
  },
  implementBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#f2b737',
    paddingVertical: 14,
    borderRadius: 14,
    marginTop: 6,
    shadowColor: '#f2b737',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.25,
    shadowRadius: 5,
    elevation: 3,
  },
  implementBtnDisabled: {
    backgroundColor: '#e2e8f0',
    shadowOpacity: 0,
    elevation: 0,
  },
  implementBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0a4d36',
  },
  resultBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f0fdf4',
    borderWidth: 1,
    borderColor: '#bbf7d0',
    borderRadius: 10,
    padding: 12,
    marginTop: 12,
  },
  resultText: {
    fontSize: 12,
    color: '#166534',
    flex: 1,
    lineHeight: 16,
  },
  bottomNav: {
    flexDirection: 'row',
    backgroundColor: '#ffffff',
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    paddingBottom: Platform.OS === 'ios' ? 24 : 10,
    paddingTop: 10,
  },
  navItem: {
    flex: 1,
    alignItems: 'center',
  },
  navLabel: {
    fontSize: 11,
    fontWeight: '500',
    color: '#94a3b8',
    marginTop: 3,
  },
  navLabelActive: {
    color: '#0a4d36',
    fontWeight: '700',
  },
  versionViewBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0a4d36',
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  versionViewBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#ffffff',
  },
  modalSafe: {
    flex: 1,
    backgroundColor: '#0a4d36',
  },
  modalHeader: {
    backgroundColor: '#0a4d36',
    paddingHorizontal: 18,
    paddingTop: Platform.OS === 'android' ? 32 : 12,
    paddingBottom: 14,
  },
  modalBackBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    marginBottom: 8,
  },
  modalBackText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '600',
  },
  modalTitle: {
    color: '#ffffff',
    fontSize: 19,
    fontWeight: '800',
  },
  modalMeta: {
    color: '#d1fae5',
    fontSize: 12,
    marginTop: 2,
  },
  modalCenter: {
    flex: 1,
    backgroundColor: '#f8fafc',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBody: {
    flex: 1,
    backgroundColor: '#f8fafc',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
  },
  modalDownloadBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#f2b737',
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    marginBottom: 14,
  },
  modalDownloadText: {
    color: '#0a4d36',
    fontSize: 13,
    fontWeight: '800',
  },
  archiveKpiRow: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 12,
  },
  archiveKpiBox: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  archiveKpiNum: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0f172a',
  },
  archiveKpiLbl: {
    fontSize: 10,
    fontWeight: '600',
    color: '#64748b',
    marginTop: 2,
  },
  archiveSearchInput: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
    color: '#0f172a',
    marginBottom: 10,
  },
  dayChip: {
    backgroundColor: '#e2e8f0',
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  dayChipActive: {
    backgroundColor: '#0a4d36',
  },
  dayChipText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  dayChipTextActive: {
    color: '#ffffff',
  },
  archiveSlotCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  archiveSlotTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  archiveSlotDay: {
    fontSize: 11,
    fontWeight: '700',
    color: '#0a4d36',
  },
  archiveSlotSessBadge: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  archiveSlotCourse: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0f172a',
  },
  archiveSlotMeta: {
    fontSize: 12,
    color: '#64748b',
    marginTop: 2,
  },
  expandedBox: {
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#f1f5f9',
  },
  emptySessText: {
    fontSize: 12,
    color: '#94a3b8',
    fontStyle: 'italic',
  },
  sessRow: {
    backgroundColor: '#f8fafc',
    borderRadius: 8,
    padding: 8,
    marginBottom: 6,
  },
  sessHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  sessDateText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0f172a',
  },
  sessStatsText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#047857',
  },
  stuLine: {
    fontSize: 11,
    color: '#334155',
    marginTop: 2,
  },
});

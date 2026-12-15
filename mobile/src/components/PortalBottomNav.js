import React from 'react';
import { StyleSheet, View, Text, TouchableOpacity, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

const HOD_TABS = [
  { key: 'hod_classes', label: 'Classes', activeIcon: 'calendar', inactiveIcon: 'calendar-outline' },
  { key: 'overview', label: 'Overview', activeIcon: 'shield-checkmark', inactiveIcon: 'shield-checkmark-outline' },
  { key: 'faculty', label: 'Faculty', activeIcon: 'people', inactiveIcon: 'people-outline' },
  { key: 'timetable', label: 'Timetable', activeIcon: 'layers', inactiveIcon: 'layers-outline' },
  { key: 'calculator', label: 'Stats & %', activeIcon: 'calculator', inactiveIcon: 'calculator-outline' },
];

const TEACHER_TABS = [
  { key: 'home', label: 'Home', activeIcon: 'home', inactiveIcon: 'home-outline' },
  { key: 'history', label: 'History', activeIcon: 'time', inactiveIcon: 'time-outline' },
  { key: 'requests', label: 'Requests', activeIcon: 'paper-plane', inactiveIcon: 'paper-plane-outline' },
  { key: 'calculator', label: 'Stats & %', activeIcon: 'calculator', inactiveIcon: 'calculator-outline' },
  { key: 'profile', label: 'Record', activeIcon: 'stats-chart', inactiveIcon: 'stats-chart-outline' },
];

export const PortalBottomNav = ({ variant = 'hod', activeTab, onTabChange }) => {
  const tabs = variant === 'teacher' ? TEACHER_TABS : HOD_TABS;

  return (
    <View style={styles.bottomNav}>
      {tabs.map((tab) => {
        const isActive = activeTab === tab.key;
        return (
          <TouchableOpacity
            key={tab.key}
            style={styles.navItem}
            onPress={() => onTabChange && onTabChange(tab.key)}
            activeOpacity={0.8}
          >
            <Ionicons
              name={isActive ? tab.activeIcon : tab.inactiveIcon}
              size={21}
              color={isActive ? '#0a4d36' : '#94a3b8'}
            />
            <Text style={[styles.navLabel, isActive && styles.navLabelActive]} numberOfLines={1}>
              {tab.label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  bottomNav: {
    flexDirection: 'row',
    backgroundColor: '#ffffff',
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    paddingVertical: 10,
    paddingBottom: Platform.OS === 'ios' ? 24 : 10,
    paddingHorizontal: 4,
  },
  navItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: '#94a3b8',
    marginTop: 3,
  },
  navLabelActive: {
    color: '#0a4d36',
    fontWeight: '700',
  },
});

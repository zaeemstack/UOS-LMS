import axios from 'axios';
import { NativeModules } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const FALLBACK_API_URL = 'http://192.168.100.226:5000/api';

/**
 * Automatically detects the PC's current LAN Wi-Fi IP from Expo/Metro's bundle URL
 * so switching between Home Wi-Fi, Hotspot, and University Wi-Fi works automatically.
 */
export function getDetectedApiUrl() {
  try {
    const scriptURL = NativeModules?.SourceCode?.scriptURL;
    if (scriptURL && typeof scriptURL === 'string') {
      const match = scriptURL.match(/^https?:\/\/(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?/i);
      if (match && match[1] && match[1] !== '127.0.0.1' && match[1] !== '0.0.0.0') {
        return `http://${match[1]}:5000/api`;
      }
    }
  } catch (_) {}
  return FALLBACK_API_URL;
}

export const DEFAULT_API_URL = getDetectedApiUrl();

const api = axios.create({
  baseURL: DEFAULT_API_URL,
  timeout: 10000,
});

// Load custom API URL only if explicitly pinned by the user
AsyncStorage.getItem('uos_server_url_pinned')
  .then(async (isPinned) => {
    if (isPinned === 'true') {
      const savedUrl = await AsyncStorage.getItem('uos_server_url');
      if (savedUrl) {
        api.defaults.baseURL = savedUrl;
      }
    } else {
      api.defaults.baseURL = getDetectedApiUrl();
    }
  })
  .catch(() => {});

// Attach JWT token and active baseURL to every request
api.interceptors.request.use(
  async (config) => {
    try {
      const token = await AsyncStorage.getItem('uos_token');
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      }
      const isPinned = await AsyncStorage.getItem('uos_server_url_pinned');
      if (isPinned === 'true') {
        const customUrl = await AsyncStorage.getItem('uos_server_url');
        if (customUrl) {
          config.baseURL = customUrl;
        }
      } else {
        config.baseURL = getDetectedApiUrl();
      }
    } catch (_) {}
    return config;
  },
  (error) => Promise.reject(error)
);

export default api;

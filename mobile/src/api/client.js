import axios from 'axios';
import { NativeModules, Platform, Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const FALLBACK_API_URL = 'http://192.168.100.226:5000/api';

/**
 * Automatically detects the backend URL:
 * - On Web: uses the active browser hostname on port 5000 (e.g. http://localhost:5000/api)
 * - On Mobile (Expo Go): extracts the PC's current LAN Wi-Fi IP from Metro's bundle URL
 */
export function getDetectedApiUrl() {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.hostname) {
      return `${window.location.protocol === 'https:' ? 'https:' : 'http:'}//${window.location.hostname}:5000/api`;
    }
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

export function showNotice(title, message) {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.alert === 'function') {
    window.alert(`${title}\n\n${message}`);
  } else {
    Alert.alert(title, message);
  }
}

export async function appendFileToFormData(formData, fieldName, pickedAsset, fallbackName, mimeType) {
  const fileName = pickedAsset?.name || fallbackName;
  if (Platform.OS === 'web') {
    if (pickedAsset?.file instanceof File || pickedAsset?.file instanceof Blob) {
      formData.append(fieldName, pickedAsset.file, fileName);
      return;
    }
    if (pickedAsset?.uri) {
      const resp = await fetch(pickedAsset.uri);
      const blob = await resp.blob();
      formData.append(fieldName, blob, fileName);
      return;
    }
  }
  formData.append(fieldName, {
    uri: Platform.OS === 'android' ? pickedAsset.uri : pickedAsset.uri.replace('file://', ''),
    name: fileName,
    type: mimeType || 'application/octet-stream',
  });
}

export const DEFAULT_API_URL = getDetectedApiUrl();

export async function resolveActiveBaseUrl() {
  try {
    const isPinned = await AsyncStorage.getItem('uos_server_url_pinned');
    if (isPinned === 'true') {
      const customUrl = await AsyncStorage.getItem('uos_server_url');
      if (customUrl) return customUrl;
    }
  } catch (_) {}
  return getDetectedApiUrl();
}

let onUnauthorizedCallback = null;
export function setUnauthorizedHandler(cb) {
  onUnauthorizedCallback = cb;
}

const api = axios.create({
  baseURL: DEFAULT_API_URL,
  timeout: 15000,
});

// Load custom API URL only if explicitly pinned by the user
resolveActiveBaseUrl()
  .then((url) => {
    api.defaults.baseURL = url;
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
      config.baseURL = await resolveActiveBaseUrl();
    } catch (_) {}
    return config;
  },
  (error) => Promise.reject(error)
);

// Auto-handle expired/invalid sessions cleanly on non-login requests
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const reqUrl = error?.config?.url || '';
    if (error?.response?.status === 401 && !reqUrl.includes('/auth/login')) {
      if (typeof onUnauthorizedCallback === 'function') {
        onUnauthorizedCallback();
      }
    }
    return Promise.reject(error);
  }
);

/**
 * Reliable React Native multipart/form-data file uploader using native fetch().
 * Avoids Axios FormData serialization bugs and lets React Native set the exact boundary header.
 */
export async function uploadMultipart(endpoint, formData, timeoutMs = 60000) {
  const baseUrl = await resolveActiveBaseUrl();
  const token = await AsyncStorage.getItem('uos_token');
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const url = `${cleanBase}${cleanPath}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: formData,
      signal: controller.signal,
    });

    const rawText = await response.text();
    let data = {};
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch (_) {
      data = { success: false, message: rawText || `Server returned status ${response.status}` };
    }

    if (response.status === 401 && typeof onUnauthorizedCallback === 'function') {
      onUnauthorizedCallback();
    }

    if (!response.ok || data?.success === false) {
      const err = new Error(data?.message || `Upload failed with status ${response.status}`);
      err.response = { status: response.status, data };
      throw err;
    }

    return { data };
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('Upload timed out. Please verify backend server connection and try again.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export default api;

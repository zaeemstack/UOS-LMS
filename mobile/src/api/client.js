import axios from 'axios';
import { NativeModules, Platform, Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const ENV_API_URL = (process.env.EXPO_PUBLIC_API_URL || '').trim().replace(/\/+$/, '');

function extractLanApiUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const match = rawUrl.match(/https?:\/\/(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?/i);
  if (match && match[1] && match[1] !== '127.0.0.1' && match[1] !== '0.0.0.0') {
    return `http://${match[1]}:5000/api`;
  }
  return null;
}

/**
 * Resolves the active backend API base URL:
 * 1. Uses EXPO_PUBLIC_API_URL when configured for production/Play Console builds.
 * 2. In development web/Expo Go, auto-detects host/LAN IP.
 */
export function getDetectedApiUrl() {
  if (ENV_API_URL) {
    return ENV_API_URL.endsWith('/api') ? ENV_API_URL : `${ENV_API_URL}/api`;
  }
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.hostname) {
      if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
        return `http://${window.location.hostname}:5000/api`;
      }
      return `${window.location.protocol}//${window.location.host}/api`;
    }
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      const sourceCode = NativeModules?.SourceCode;
      const scriptURL =
        sourceCode?.scriptURL ||
        (typeof sourceCode?.getConstants === 'function' ? sourceCode.getConstants()?.scriptURL : null);
      const fromScript = extractLanApiUrl(scriptURL);
      if (fromScript) return fromScript;

      const fromStack = extractLanApiUrl(new Error().stack);
      if (fromStack) return fromStack;
    }
  } catch (_) {}
  return '';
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
 * Reliable React Native & Web multipart/form-data file uploader using XMLHttpRequest.
 * Avoids Expo SDK 58 winter fetch() rejecting React Native { uri, name, type } FormData parts.
 */
export async function uploadMultipart(endpoint, formData, timeoutMs = 60000) {
  const baseUrl = await resolveActiveBaseUrl();
  const token = await AsyncStorage.getItem('uos_token');
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const url = `${cleanBase}${cleanPath}`;

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.timeout = timeoutMs;
    xhr.setRequestHeader('Accept', 'application/json');
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }

    xhr.onload = () => {
      const rawText = xhr.responseText || '';
      let data = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch (_) {
        data = { success: false, message: rawText || `Server returned status ${xhr.status}` };
      }

      if (xhr.status === 401 && typeof onUnauthorizedCallback === 'function') {
        onUnauthorizedCallback();
      }

      if (xhr.status < 200 || xhr.status >= 300 || data?.success === false) {
        const err = new Error(data?.message || `Upload failed with status ${xhr.status}`);
        err.response = { status: xhr.status, data };
        reject(err);
        return;
      }

      resolve({ data });
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading. Please check your internet connection and server availability.'));
    };

    xhr.ontimeout = () => {
      reject(new Error('Upload timed out. Please verify backend server connection and try again.'));
    };

    xhr.send(formData);
  });
}

export default api;

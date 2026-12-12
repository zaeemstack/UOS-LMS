import axios from 'axios';
import { NativeModules, Platform, Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const FALLBACK_API_URL = 'http://10.137.128.105:5000/api';

function extractLanApiUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const match = rawUrl.match(/https?:\/\/(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?/i);
  if (match && match[1] && match[1] !== '127.0.0.1' && match[1] !== '0.0.0.0') {
    return `http://${match[1]}:5000/api`;
  }
  return null;
}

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
    const sourceCode = NativeModules?.SourceCode;
    const scriptURL =
      sourceCode?.scriptURL ||
      (typeof sourceCode?.getConstants === 'function' ? sourceCode.getConstants()?.scriptURL : null);
    const fromScript = extractLanApiUrl(scriptURL);
    if (fromScript) return fromScript;

    const fromStack = extractLanApiUrl(new Error().stack);
    if (fromStack) return fromStack;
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
      reject(new Error(`Network error while uploading to ${url}. Ensure backend is running and phone + PC are on the same Wi-Fi.`));
    };

    xhr.ontimeout = () => {
      reject(new Error('Upload timed out. Please verify backend server connection and try again.'));
    };

    xhr.send(formData);
  });
}

export default api;

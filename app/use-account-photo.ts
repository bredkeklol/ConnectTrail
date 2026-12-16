import { useEffect, useRef, useState } from 'react';
import { apiFetch, appStorage } from './clean-storage';

async function displayPhoto(source: string): Promise<{ url: string; objectUrl: boolean }> {
  if (!source) return { url: '', objectUrl: false };
  if (source.startsWith('data:') || !source.startsWith('/api/')) return { url: source, objectUrl: false };
  const response = await apiFetch(source, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Profile photo request failed (${response.status})`);
  return { url: URL.createObjectURL(await response.blob()), objectUrl: true };
}

/** Loads the signed-in account's photo from the server, using an authenticated
 * fetch for private API images so browser <img> requests never lose the token. */
export function useAccountPhoto() {
  const [photo, setPhoto] = useState('');
  const objectUrl = useRef('');

  useEffect(() => {
    let active = true;
    let requestId = 0;
    const show = async (source: string) => {
      const id = ++requestId;
      try {
        const result = await displayPhoto(source);
        if (!active || id !== requestId) {
          if (result.objectUrl) URL.revokeObjectURL(result.url);
          return;
        }
        if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
        objectUrl.current = result.objectUrl ? result.url : '';
        setPhoto(result.url);
      } catch {
        if (active && id === requestId) {
          if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
          objectUrl.current = '';
          setPhoto('');
        }
      }
    };
    const readLocal = () => {
      try {
        const profile = JSON.parse(appStorage.getItem('patikayolcusu-participant-profile') || '{}');
        void show(typeof profile.photo === 'string' ? profile.photo : '');
      } catch { void show(''); }
    };
    const refresh = async () => {
      const id = ++requestId;
      try {
        const response = await apiFetch('/api/member-profile', { cache: 'no-store' });
        if (!response.ok) throw new Error('Profile request failed');
        const data = await response.json() as { memberProfile?: { photo?: unknown } | null };
        if (!active || id !== requestId) return;
        await show(typeof data.memberProfile?.photo === 'string' ? data.memberProfile.photo : '');
      } catch {
        if (active && id === requestId) readLocal();
      }
    };
    readLocal();
    void refresh();
    const onUpdate = () => { void refresh(); };
    window.addEventListener('patikayolcusu-member-profile-updated', onUpdate);
    window.addEventListener('storage', onUpdate);
    window.addEventListener('focus', onUpdate);
    return () => {
      active = false;
      requestId++;
      window.removeEventListener('patikayolcusu-member-profile-updated', onUpdate);
      window.removeEventListener('storage', onUpdate);
      window.removeEventListener('focus', onUpdate);
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    };
  }, []);

  return photo;
}

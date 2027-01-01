import { useEffect, useState } from 'react';
import { useModuleApi } from '../../core';

export type LoadedImage = { status: 'loading' } | { status: 'ready'; url: string } | { status: 'error'; error: string };

/** Loads an image file. Change `version` to read a file again after it was overwritten. */
export function useImage(filePath: string, version = 0): LoadedImage {
  const { host } = useModuleApi();
  const [image, setImage] = useState<LoadedImage>({ status: 'loading' });

  useEffect(() => {
    let url: string | null = null;
    let stale = false;
    setImage({ status: 'loading' });
    void host.images.read(filePath).then((result) => {
      if (stale) return;
      if (!result.ok) {
        setImage({ status: 'error', error: result.error });
        return;
      }
      url = URL.createObjectURL(new Blob([new Uint8Array(result.data)], { type: result.mime }));
      setImage({ status: 'ready', url });
    });
    return () => {
      stale = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [host, filePath, version]);

  return image;
}

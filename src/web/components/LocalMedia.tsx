import { useState, type Ref } from 'react';
import { isAudio, isVideo } from '../../shared/media';
import { useT } from '../i18n';

/**
 * A video or audio file from this computer, played with the browser's own controls (served by /media;
 * see shared/media.ts). `onError`: it could not be loaded (not there, or not a file the browser plays).
 */
export function MediaPlayer({
  src,
  path,
  title,
  onError,
  ref,
}: {
  src: string;
  path: string;
  title: string;
  onError: () => void;
  ref?: Ref<HTMLMediaElement>;
}) {
  return isVideo(path) ? (
    <video
      ref={ref as Ref<HTMLVideoElement>}
      className="chat-media"
      src={src}
      controls
      preload="metadata"
      title={title}
      onError={onError}
    />
  ) : (
    <audio
      ref={ref as Ref<HTMLAudioElement>}
      className="chat-audio"
      src={src}
      controls
      preload="metadata"
      title={title}
      onError={onError}
    />
  );
}

/** An image, video or audio file from this computer that a reply embeds (served by /media; see shared/media.ts). */
export function LocalMedia({ src, path, alt }: { src: string; path: string; alt: string }) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  const name = path.split('/').pop() || path;

  const playable = isVideo(path) || isAudio(path);
  if (failed) {
    return (
      <span className="media-missing" title={path}>
        {playable ? t.message.mediaCantPlay(path) : t.message.mediaMissing(path)}
      </span>
    );
  }
  if (playable) return <MediaPlayer src={src} path={path} title={alt || name} onError={() => setFailed(true)} />;
  return (
    <a className="chat-media-link" href={src} target="_blank" rel="noreferrer" title={t.message.openImage(alt || name)}>
      <img className="chat-media" src={src} alt={alt || name} loading="lazy" onError={() => setFailed(true)} />
    </a>
  );
}

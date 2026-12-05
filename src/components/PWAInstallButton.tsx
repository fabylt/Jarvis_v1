import React, { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/80 px-3.5 py-2 text-xs font-medium text-slate-100 transition-colors hover:border-sky-500/60 hover:bg-slate-800 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-sky-400"
      >
        {isIOS ? <Smartphone className="h-3.5 w-3.5 text-sky-400" /> : <Download className="h-3.5 w-3.5 text-sky-400" />}
        <span>{isInstallable ? 'Installa PWA' : 'Installa su dispositivo'}</span>
      </button>

      {showGuide && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-800 bg-[#111827] p-6 shadow-2xl">
            <div className="flex items-center justify-between gap-4">
              <h3 id="pwa-install-title" className="text-base font-semibold text-slate-100">
                Installazione PWA Multi-Dispositivo
              </h3>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Chiudi guida installazione"
                className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-sm leading-relaxed text-slate-300">
              {isIOS ? (
                <p>
                  Su iPhone e iPad tocca <strong>Condividi</strong> nella barra di Safari, poi seleziona{' '}
                  <strong>Aggiungi alla schermata Home</strong> per avviare J.A.R.V.I.S. a schermo intero con microfono nativo.
                </p>
              ) : (
                <p>
                  Su Chrome, Edge o Android apri il menu del browser e seleziona <strong>Installa applicazione</strong> o{' '}
                  <strong>Aggiungi a schermata Home</strong>. Su Proxmox assicurati di collegarti via HTTPS (Caddy + Tailscale) per abilitare il microfono.
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-5 w-full rounded-lg bg-sky-500 px-4 py-2.5 text-sm font-medium text-slate-950 transition-colors hover:bg-sky-400"
            >
              Ho capito
            </button>
          </div>
        </div>
      )}
    </>
  );
};

import React from 'react';
import type { IpcErrorShape } from '../../main/ipc/channels';

export const ErrorBanner: React.FC<{
  error: IpcErrorShape | null;
  onDismiss?: () => void;
}> = ({ error, onDismiss }) => {
  if (!error) return null;
  return (
    <div className="alert alert-error" role="alert">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <strong>{error.title}</strong>
        {onDismiss && (
          <button className="btn" type="button" onClick={onDismiss} style={{ padding: '2px 8px' }}>
            Kapat
          </button>
        )}
      </div>
      <div style={{ marginTop: 4 }}>
        <strong>Ne oldu:</strong> {error.message}
      </div>
      {error.actionHint && (
        <div style={{ marginTop: 4 }}>
          <strong>Ne yapabilirsiniz:</strong> {error.actionHint}
        </div>
      )}
    </div>
  );
};

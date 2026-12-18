'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { parseSignupSession, type SignupSession } from '@/lib/whatsapp/coexistence';

interface SignupConfig {
  available: boolean;
  app_id?: string;
  config_id?: string;
  graph_version?: string;
}

interface FacebookSdk {
  init: (options: Record<string, unknown>) => void;
  login: (
    callback: (response: { authResponse?: { code?: string } | null }) => void,
    options: Record<string, unknown>,
  ) => void;
}

declare global {
  interface Window {
    FB?: FacebookSdk;
    fbAsyncInit?: () => void;
  }
}

const SDK_ID = 'facebook-jssdk';

function isFacebookOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname;
    return host === 'facebook.com' || host.endsWith('.facebook.com');
  } catch {
    return false;
  }
}

/**
 * Connects the clinic's number through Meta's Embedded Signup while it
 * stays in use on the WhatsApp Business app ("coexistence"). The popup
 * is Meta's; this card only opens it and hands the result to the
 * server, which never shows the resulting token to the browser.
 */
export function WhatsAppEmbeddedSignup({
  coexistence,
  onConnected,
}: {
  /** The saved number is already connected this way. */
  coexistence: boolean;
  onConnected: () => void;
}) {
  const [config, setConfig] = useState<SignupConfig | null>(null);
  const [sdkReady, setSdkReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [importPhoneData, setImportPhoneData] = useState(false);
  const sessionRef = useRef<SignupSession | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/whatsapp/embedded-signup')
      .then((res) => (res.ok ? res.json() : { available: false }))
      .then((data: SignupConfig) => {
        if (!cancelled) setConfig(data);
      })
      .catch(() => {
        if (!cancelled) setConfig({ available: false });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load Meta's SDK ahead of the click: the popup must open straight
  // from the click or the browser blocks it.
  useEffect(() => {
    if (!config?.available || !config.app_id) return;
    const init = () => {
      window.FB?.init({
        appId: config.app_id,
        autoLogAppEvents: true,
        xfbml: false,
        version: config.graph_version,
      });
      setSdkReady(true);
    };
    if (window.FB) {
      init();
      return;
    }
    window.fbAsyncInit = init;
    if (!document.getElementById(SDK_ID)) {
      const script = document.createElement('script');
      script.id = SDK_ID;
      script.src = 'https://connect.facebook.net/pt_BR/sdk.js';
      script.async = true;
      script.defer = true;
      script.crossOrigin = 'anonymous';
      document.body.appendChild(script);
    }
  }, [config]);

  // The popup reports which account and number were chosen through a
  // window message, separately from the authorisation code.
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (!isFacebookOrigin(event.origin)) return;
      let data: { type?: string; event?: string; data?: Record<string, unknown> };
      try {
        data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (data?.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (data.event === 'ERROR') {
        const message = typeof data.data?.error_message === 'string' ? data.data.error_message : '';
        toast.error(`A Meta interrompeu o cadastro${message ? `: ${message}` : '.'}`);
      } else if (data.event === 'CANCEL') {
        sessionRef.current = null;
      } else if (typeof data.event === 'string' && data.event.startsWith('FINISH')) {
        sessionRef.current = parseSignupSession(data.data);
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const finish = useCallback(
    async (code: string) => {
      // The message and the code arrive in no fixed order.
      for (let i = 0; i < 30 && !sessionRef.current?.wabaId; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const session = sessionRef.current;
      if (!session?.wabaId) {
        setBusy(false);
        toast.error('A Meta não informou qual conta foi conectada. Tente de novo.');
        return;
      }
      const res = await fetch('/api/whatsapp/embedded-signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          waba_id: session.wabaId,
          phone_number_id: session.phoneNumberId,
          business_id: session.businessId,
          import_phone_data: importPhoneData,
        }),
      }).catch(() => null);
      const data = res ? await res.json().catch(() => null) : null;
      setBusy(false);
      if (!res || !res.ok || !data?.success) {
        toast.error(data?.error ?? 'Não foi possível concluir a conexão.');
        if (data?.error) onConnected();
        return;
      }
      toast.success(
        data.coexistence
          ? 'Número conectado. O aplicativo do celular continua funcionando.'
          : 'Número conectado.',
      );
      for (const warning of (data.warnings ?? []) as string[]) toast.warning(warning);
      if (data.import_requested) {
        toast.info('A importação dos contatos e conversas do celular começou e pode levar alguns minutos.');
      }
      onConnected();
    },
    [importPhoneData, onConnected],
  );

  function connect() {
    if (!window.FB || !config?.config_id) return;
    sessionRef.current = null;
    setBusy(true);
    window.FB.login(
      (response) => {
        const code = response.authResponse?.code;
        if (!code) {
          setBusy(false);
          return;
        }
        void finish(code);
      },
      {
        config_id: config.config_id,
        response_type: 'code',
        override_default_response_type: true,
        extras: {
          setup: {},
          featureType: 'whatsapp_business_app_onboarding',
          sessionInfoVersion: '3',
        },
      },
    );
  }

  if (!config) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-foreground">
          Conectar o número que já está no celular
        </CardTitle>
        <CardDescription className="text-muted-foreground">
          Liga o número ao CRM sem tirá-lo do aplicativo WhatsApp Business. A equipe
          continua podendo responder pelo celular, e o que for respondido por lá aparece
          aqui.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!config.available ? (
          <p className="text-sm text-muted-foreground">
            Esta opção ainda não foi ativada neste servidor. Faltam as variáveis
            META_ES_APP_ID, META_ES_APP_SECRET e META_ES_CONFIG_ID no EasyPanel.
          </p>
        ) : (
          <>
            {coexistence && (
              <p className="text-sm text-foreground">
                O número atual já está conectado junto com o aplicativo do celular.
              </p>
            )}
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              <li>Tenha em mãos o celular com o WhatsApp Business: a Meta pede para ler um código nele.</li>
              <li>Abra o aplicativo no celular pelo menos uma vez a cada 14 dias, ou a Meta desfaz a ligação.</li>
              <li>Listas de transmissão, mensagens temporárias e visualização única deixam de funcionar no aplicativo.</li>
              <li>Enquanto alguém responde uma conversa pelo celular, o agente de IA fica em silêncio nela por 2 horas.</li>
            </ul>
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                className="mt-1 size-4"
                checked={importPhoneData}
                disabled={busy}
                onChange={(e) => setImportPhoneData(e.target.checked)}
              />
              <span>
                <span className="block text-foreground">
                  Trazer os contatos e as conversas dos últimos 6 meses do celular
                </span>
                <span className="block text-xs text-muted-foreground">
                  Só o texto das conversas, sem fotos, áudios e documentos. Quem tem acesso
                  ao CRM passa a ver essas conversas. Só pode ser pedido agora, no momento
                  da conexão.
                </span>
              </span>
            </label>
            <Button type="button" disabled={!sdkReady || busy} onClick={connect}>
              {busy ? 'Conectando…' : coexistence ? 'Conectar de novo' : 'Conectar com a Meta'}
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}

import { registerPlugin, WebPlugin } from "@capacitor/core";

class ConnectTrailOfflineServerWeb extends WebPlugin {
  async start() {
    throw this.unimplemented("ConnectTrailOfflineServer is only available in the native iOS/Android shell");
  }

  async stop() {}

  async getStatus() {
    return { running: false, baseUrl: null, port: 0, maps: 0 };
  }
}

export const ConnectTrailOfflineServer = registerPlugin("ConnectTrailOfflineServer", {
  web: () => Promise.resolve(new ConnectTrailOfflineServerWeb()),
});

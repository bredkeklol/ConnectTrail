"use strict";

const { registerPlugin, WebPlugin } = require("@capacitor/core");

class ConnectTrailOfflineServerWeb extends WebPlugin {
  async start() {
    throw this.unimplemented("ConnectTrailOfflineServer is only available in the native iOS/Android shell");
  }

  async stop() {}

  async getStatus() {
    return { running: false, baseUrl: null, port: 0, maps: 0 };
  }
}

const ConnectTrailOfflineServer = registerPlugin("ConnectTrailOfflineServer", {
  web: () => Promise.resolve(new ConnectTrailOfflineServerWeb()),
});

module.exports = { ConnectTrailOfflineServer };

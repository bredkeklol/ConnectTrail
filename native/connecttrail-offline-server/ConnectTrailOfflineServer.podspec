Pod::Spec.new do |s|
  s.name = 'ConnectTrailOfflineServer'
  s.version = '1.0.0'
  s.summary = 'Loopback HTTP server serving offline MBTiles files to the Capacitor WebView.'
  s.license = 'MIT'
  s.homepage = 'https://connecttrail.app'
  s.author = 'ConnectTrail'
  s.source = { :git => 'https://example.invalid/connecttrail-offline-server.git', :tag => s.version.to_s }
  s.source_files = 'ios/Sources/**/*.{swift,h,m}'
  s.ios.deployment_target = '14.0'
  s.dependency 'Capacitor'
  s.libraries = 'sqlite3'
  s.swift_version = '5.1'
end

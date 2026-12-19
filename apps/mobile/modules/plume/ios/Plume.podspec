Pod::Spec.new do |s|
  s.name = 'Plume'
  s.version = '0.0.1'
  s.summary = 'The Plume editor as a React Native view.'
  s.homepage = 'https://github.com/lydiehq/lydie'
  s.license = 'AGPL-3.0-only'
  s.author = 'Lydie'
  s.source = { :path => '.' }
  s.platform = :ios, '17.0'
  s.swift_version = '5.9'
  s.static_framework = true
  s.source_files = '*.swift'
  # Built by `bun run build:plume`: the engine with Lydie's schema, as one script.
  s.resource_bundles = { 'PlumeEngine' => ['plume-engine.js'] }
  s.dependency 'ExpoModulesCore'
  # Added to the Podfile by plugins/with-plume-kit.js.
  s.dependency 'PlumeKit'
end

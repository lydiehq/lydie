# The engine with Lydie's schema and the one for hosted pages, each one script. CocoaPods lists a pod's resources when it
# installs, so the script has to exist by then: a hook that runs after `pod install` (EAS's
# post-install) is too late, and the app then stops at the first page for want of its engine.
engines = ['plume-engine.js', 'plume-hosted-engine.js']
app = File.expand_path('../../..', __dir__)
system('bun', 'run', 'build:plume', chdir: app, out: File::NULL) || raise('Plume: `bun run build:plume` failed')
engines.each do |engine|
  raise "Plume: #{engine} was not built" unless File.size?(File.join(__dir__, engine))
end

Pod::Spec.new do |s|
  s.name = 'Plume'
  s.version = '0.0.1'
  s.summary = 'The Plume editor as a React Native view.'
  s.homepage = 'https://github.com/lydiehq/lydie'
  s.license = 'AGPL-3.0-only'
  s.author = 'Lydie'
  s.source = { :path => '.' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.source_files = '*.swift'
  s.resource_bundles = { 'PlumeEngine' => engines }
  s.frameworks = 'GameController'
  s.dependency 'ExpoModulesCore'
  # Added to the Podfile by plugins/with-plume-kit.js.
  s.dependency 'PlumeKit'
end

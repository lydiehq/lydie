Pod::Spec.new do |s|
  s.name = 'LydiePhotos'
  s.version = '0.0.1'
  s.summary = 'Photos made ready for a page, and the document scanner.'
  s.homepage = 'https://github.com/lydiehq/lydie'
  s.license = 'AGPL-3.0-only'
  s.author = 'Lydie'
  s.source = { :path => '.' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.source_files = '*.swift'
  s.frameworks = 'ImageIO', 'UniformTypeIdentifiers', 'VisionKit'
  s.dependency 'ExpoModulesCore'
end

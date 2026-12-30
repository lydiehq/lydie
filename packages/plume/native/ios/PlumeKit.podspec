Pod::Spec.new do |s|
  s.name = 'PlumeKit'
  s.version = '0.0.1'
  s.summary = 'A UITextView that edits a ProseMirror document through the Plume engine.'
  s.homepage = 'https://github.com/lydiehq/lydie'
  s.license = 'MIT'
  s.author = 'Lydie'
  s.source = { :path => '.' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.source_files = 'Sources/PlumeKit/*.swift'
  s.frameworks = 'UIKit', 'JavaScriptCore'
end

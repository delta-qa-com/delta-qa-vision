# The public repository of the SDKs: the one address that names it in this gem.
repository = "https://github.com/delta-qa-com/delta-qa-vision"

Gem::Specification.new do |spec|
  spec.name = "delta-qa-vision"
  spec.version = "0.0.0"
  spec.summary = "Delta-QA Vision SDK: a Selenium, Playwright, Ferrum, Capybara or Watir test sends its pages to Delta-QA and reads the verdict"
  spec.authors = ["Delta-QA"]
  spec.email = ["support@delta-qa.com"]
  spec.homepage = "https://delta-qa.com"
  spec.metadata = { "homepage_uri" => spec.homepage, "source_code_uri" => repository }
  spec.license = "Apache-2.0"
  spec.required_ruby_version = ">= 3.3"
  # The capture script, copied by scripts/copy_capture.rb, travels in the gem.
  spec.files = Dir["lib/**/*.rb"] + ["lib/delta_qa/vision/delta-qa-capture.js", "LICENSE", "NOTICE", "README.md"]
  spec.require_paths = ["lib"]
  # No runtime dependency: the framework (Selenium, Playwright, Ferrum, Capybara, Watir) is the test's own, at the version it chose.
end

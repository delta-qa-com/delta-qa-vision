# Copies the capture script of the repository (../capture/) into the gem.
#
# The one script every Vision SDK carries: the Ruby SDK has no page rule of its own. The copy is never
# edited nor committed (.gitignore); test/contracts_test.rb refuses one that is missing or behind.

root = File.expand_path("..", __dir__)
source = File.expand_path("../capture/delta-qa-capture.js", root)
target = File.join(root, "lib/delta_qa/vision/delta-qa-capture.js")

abort "#{source} is missing: the capture script lives in capture/ of this repository" unless File.exist?(source)
script = File.read(source, encoding: "UTF-8")
abort "#{source} is not the capture script: it declares no DeltaQaCapture" unless script.include?("DeltaQaCapture")
File.write(target, script, encoding: "UTF-8")

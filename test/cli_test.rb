# frozen_string_literal: true

require "json"
require "minitest/autorun"
require "open3"
require "tmpdir"

class CliTest < Minitest::Test
  CLI = File.expand_path("../bin/compile", __dir__)

  def test_writes_the_program_to_stdout
    with_inputs do |contracts, source|
      stdout, stderr, status = execute(contracts, source)
      assert status.success?, stderr
      assert_empty stderr
      assert_equal({
        "version" => 1,
        "scene" => "gallery",
        "passes" => { "glow" => { "input" => "glow_strength", "op" => "zero" } }
      }, JSON.parse(stdout))
    end
  end

  def test_policy_errors_include_the_file_and_line
    with_inputs do |contracts, source|
      File.write(source, "scene gallery version 1\nskip glow when weight is zero\n")
      stdout, stderr, status = execute(contracts, source)
      assert_equal 1, status.exitstatus
      assert_empty stdout
      assert_includes stderr, %(#{source}:2: pass "glow" expects input "glow_strength")
    end
  end

  def test_malformed_registry_and_usage_are_reported
    with_inputs do |contracts, source|
      File.write(contracts, "{")
      stdout, stderr, status = execute(contracts, source)
      assert_equal 1, status.exitstatus
      assert_empty stdout
      assert_includes stderr, "#{contracts}: invalid JSON"
    end

    stdout, stderr, status = execute
    assert_equal 2, status.exitstatus
    assert_empty stdout
    assert_includes stderr, "ruby bin/compile CONTRACTS.json SOURCE.scene"
  end

  private

  def with_inputs
    Dir.mktmpdir do |directory|
      contracts = File.join(directory, "contracts.json")
      source = File.join(directory, "gallery.scene")
      File.write(contracts, JSON.generate({ "gallery" => { "glow" => "glow_strength" } }))
      File.write(source, "scene gallery version 1\nskip glow when glow_strength is zero\n")
      yield contracts, source
    end
  end

  def execute(*arguments)
    Open3.capture3(RbConfig.ruby, CLI, *arguments)
  end
end

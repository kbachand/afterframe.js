# frozen_string_literal: true

require "json"
require "minitest/autorun"
require_relative "../lib/afterframe"

class AnimationCompilerTest < Minitest::Test
  HEADER = "scene lantern version 2\nduration 1000\n"

  def test_compiles_scalar_tracks_in_deterministic_order
    glow = "key glow 0 0 smooth\nkey glow 1000 1 linear\n"
    angle = "key key-angle 0 -2e-1 linear\nkey key-angle 1000 .4 hold\n"
    program = compile(HEADER + angle + glow)

    assert_equal({
      "version" => 2, "scene" => "lantern", "duration_ms" => 1000,
      "tracks" => {
        "glow" => [ { "at" => 0, "value" => 0.0, "ease" => "smooth" }, { "at" => 1000, "value" => 1.0, "ease" => "linear" } ],
        "key-angle" => [ { "at" => 0, "value" => -0.2, "ease" => "linear" }, { "at" => 1000, "value" => 0.4, "ease" => "hold" } ]
      }
    }, program)
    assert_equal JSON.generate(program), JSON.generate(compile(HEADER + glow + angle))
    assert_raises(FrozenError) { program.dig("tracks", "glow", 0)["value"] = 8 }
  end

  def test_comments_crlf_and_interleaved_tracks
    source = "# Opening lumière\r\n\tscene lantern version 2\r\n\tduration 1000\r\n\r\n" \
      "key z 0 0 smooth # ease out\r\nkey a 0 2 linear\r\nkey z 1000 1 linear\r\nkey a 1000 3 hold\r\n"
    assert_equal [ "a", "z" ], compile(source).fetch("tracks").keys
  end

  def test_optional_surface_profile_keeps_its_own_version
    keys = "key detail 0 0 smooth\nkey detail 1000 1 linear\n"
    program = compile(HEADER + "surface brushed-metal version 1\n" + keys)
    assert_equal({ "name" => "brushed-metal", "version" => 1 }, program.fetch("surface"))
    refute compile(HEADER + keys).key?("surface")
    assert_raises(FrozenError) { program.fetch("surface")["version"] = 2 }
    assert_compile_error HEADER + "surface tissue version 0\n" + keys, 3, "surface version must be between 1 and 65535"
    assert_compile_error HEADER + "surface bad/name version 1\n" + keys, 3, "expected 'surface <profile> version <number>'"
  end

  def test_optional_budget_works_with_and_without_a_surface
    keys = "key glow 0 0 smooth\nkey glow 1000 1 linear\n"
    program = compile(HEADER + "surface tissue version 2\nbudget frame 24 min-scale 0.8 # motion\n" + keys)
    assert_equal({ "frame_ms" => 24, "min_scale" => 0.8 }, program.fetch("budget"))
    assert_raises(FrozenError) { program.fetch("budget")["frame_ms"] = 0 }
    refute compile(HEADER + keys).key?("budget")
    [ [ 8, ".5" ], [ 100, "1" ] ].each do |ms, floor|
      budget = compile(HEADER + "budget frame #{ms} min-scale #{floor}\n" + keys).fetch("budget")
      assert_equal({ "frame_ms" => ms, "min_scale" => floor.to_f }, budget)
    end
  end

  def test_reports_malformed_or_misplaced_budgets
    prefix = "budget frame 24 min-scale "
    keys = "key glow 0 0 smooth\nkey glow 1000 1 linear\n"
    [ "budget", "budget fps 24 min-scale .8", "budget frame 24.0 min-scale .8", "budget frame 024 min-scale .8",
      "budget frame 24 scale .8", "#{prefix}0.8 extra" ].each do |statement|
      assert_compile_error HEADER + statement + "\n" + keys, 3, "expected 'budget frame <milliseconds> min-scale <fraction>'"
    end
    [ 7, 101 ].each do |ms|
      assert_compile_error HEADER + "budget frame #{ms} min-scale .8\n" + keys, 3, "frame budget must be between 8 and 100 milliseconds"
    end
    %w[.49 1.001 NaN .e9 1e999].each do |scale|
      assert_compile_error HEADER + prefix + scale + "\n" + keys, 3, "minimum scale must be between 0.5 and 1"
    end
    statement = "#{prefix}0.8\n"
    [ statement * 2 + keys, statement + "surface tissue version 1\n" + keys, keys + statement ].each do |source|
      error = assert_raises(Afterframe::CompileError) { compile(HEADER + source) }
      assert_equal source.start_with?("key") ? 5 : 4, error.line
    end
  end

  def test_reports_source_and_duration_errors
    assert_compile_error "# Nothing", 1, "expected 'scene <name> version 2'"
    assert_compile_error "scene lantern version 1", 1, 'unsupported language version "1"'
    assert_compile_error "scene lantern version 2\nduration 01", 2, "expected 'duration <milliseconds>'"
    assert_compile_error "scene lantern version 2\nduration 0", 2, "duration must be between 1 and 3600000 milliseconds"
    assert_compile_error HEADER, 2, "expected at least one animation track"
    assert_compile_error HEADER + "# \xFF\n", 3, "invalid source encoding"
  end

  def test_rejects_unsupported_keys_and_unsafe_values
    assert_compile_error HEADER + "key glow 0 1", 3, "expected 'key <track> <milliseconds> <value> <linear|smooth|hold>'"
    assert_compile_error HEADER + "key __proto__ 0 1 linear", 3, 'invalid track name "__proto__"'
    assert_compile_error HEADER + "key glow -1 1 linear", 3, "key time must be an integer between 0 and 1000 milliseconds"
    assert_compile_error HEADER + "key glow 0 1e999 linear", 3, "key value must be a finite number between -1000000 and 1000000"
    assert_compile_error HEADER + "key glow 0 1000001 linear", 3, "key value must be a finite number between -1000000 and 1000000"
    assert_compile_error HEADER + "key glow 0 1 spring", 3, 'unknown easing "spring"'
  end

  def test_requires_increasing_keys_and_both_endpoints
    assert_compile_error HEADER + "key glow 1 0 linear", 3, 'track "glow" must start at 0 milliseconds'
    assert_compile_error HEADER + "key glow 0 0 linear\nkey glow 900 1 linear", 4, 'track "glow" must end at 1000 milliseconds'
    assert_compile_error HEADER + "key glow 0 0 linear\nkey glow 0 1 linear", 4, 'times for track "glow" must be strictly increasing'
  end

  def test_bounds_the_number_of_tracks_and_keys
    many_tracks = (0..64).map { |index| "key track#{index} 0 0 hold\n" }.join
    assert_compile_error HEADER + many_tracks, 67, "scene exceeds 64 tracks"
    many_keys = (0..1024).map { |index| "key glow #{index} 0 hold\n" }.join
    assert_compile_error "scene lantern version 2\nduration 2000\n" + many_keys, 1027, 'track "glow" exceeds 1024 keys'
  end

  private

  def compile(source)
    Afterframe.compile(source, filename: "lantern.scene")
  end

  def assert_compile_error(source, line, message)
    error = assert_raises(Afterframe::CompileError) { compile(source) }
    assert_equal "lantern.scene:#{line}: #{message}", error.message
    assert_equal "lantern.scene", error.filename
    assert_equal line, error.line
  end
end

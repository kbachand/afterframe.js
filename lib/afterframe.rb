# frozen_string_literal: true

module Afterframe
  VERSION = 2
  MAX_SOURCE_BYTES = 1_048_576
  MAX_DURATION_MS = 3_600_000
  MAX_TRACKS = 64
  MAX_FIBERS = 64
  MAX_KEYS = 1_024
  MAX_ABS_VALUE = 1_000_000
  IDENTIFIER = /\A[A-Za-z_][A-Za-z0-9_-]{0,63}\z/
  SLOT = /\A[A-Za-z_][A-Za-z0-9_]{0,63}\z/
  INTEGER = /\A(?:0|[1-9][0-9]{0,6})\z/
  DECIMAL = /\A[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?\z/
  TRACK_RESERVED = %w[__proto__ constructor prototype].freeze
  EASING = %w[linear smooth hold].freeze

  class CompileError < StandardError
    attr_reader :filename, :line

    def initialize(filename, line, message)
      @filename = filename
      @line = line
      super("#{filename}:#{line}: #{message}")
    end
  end

  def self.compile(source, filename: "<scene>")
    Compiler.new(filename).compile(source)
  end

  class Compiler
    def initialize(filename)
      @filename = filename
    end

    def compile(source)
      validate_source(source)
      statements = source.each_line.with_index(1).filter_map do |line, number|
        fail_at(number, "invalid source encoding") unless line.valid_encoding?
        words = line.partition("#").first.split
        [ words, number ] unless words.empty?
      end

      header, header_line = statements.shift || [ [], 1 ]
      scene = parse_header(header, header_line)
      duration, duration_line = statements.shift || [ [], header_line ]
      duration_ms = parse_duration(duration, duration_line)
      surface = parse_surface(*statements.shift) if statements.first&.first&.first == "surface"
      budget = parse_budget(*statements.shift) if statements.first&.first&.first == "budget"
      declarations = []
      while statements.first&.first&.first == "fiber"
        fail_at(statements.first.last, "scene exceeds #{MAX_FIBERS} fibers") if declarations.length >= MAX_FIBERS
        declarations << statements.shift
      end
      tracks = parse_tracks(statements, duration_ms, duration_line)

      program = { "version" => VERSION, "scene" => scene.freeze, "duration_ms" => duration_ms, "tracks" => tracks }
      program["surface"] = surface if surface
      program["budget"] = budget if budget
      program["fibers"] = parse_fibers(declarations, tracks) unless declarations.empty?
      program.freeze
    end

    private

    def validate_source(source)
      unless source.is_a?(String) && source.encoding.ascii_compatible?
        fail_at(1, "expected source text in an ASCII-compatible encoding")
      end
      fail_at(1, "source exceeds #{MAX_SOURCE_BYTES} bytes") if source.bytesize > MAX_SOURCE_BYTES
    end

    def parse_header(words, line)
      keyword, scene, version_keyword, version = words
      unless words.length == 4 && keyword == "scene" && version_keyword == "version" && IDENTIFIER.match?(scene)
        fail_at(line, "expected 'scene <name> version 2'")
      end
      fail_at(line, "unsupported language version #{version.inspect}") unless version == VERSION.to_s
      scene
    end

    def parse_duration(words, line)
      keyword, number = words
      unless words.length == 2 && keyword == "duration" && INTEGER.match?(number)
        fail_at(line, "expected 'duration <milliseconds>'")
      end
      milliseconds = number.to_i
      unless milliseconds.between?(1, MAX_DURATION_MS)
        fail_at(line, "duration must be between 1 and #{MAX_DURATION_MS} milliseconds")
      end
      milliseconds
    end

    def parse_surface(words, line)
      _, name, version_keyword, version = words
      unless words.length == 4 && IDENTIFIER.match?(name) && version_keyword == "version" && INTEGER.match?(version)
        fail_at(line, "expected 'surface <profile> version <number>'")
      end
      unless version.to_i.between?(1, 65_535)
        fail_at(line, "surface version must be between 1 and 65535")
      end

      { "name" => name.freeze, "version" => version.to_i }.freeze
    end

    def parse_budget(words, line)
      _, target, number, option, scale = words
      unless words.length == 5 && target == "frame" && INTEGER.match?(number) && option == "min-scale"
        fail_at(line, "expected 'budget frame <milliseconds> min-scale <fraction>'")
      end
      frame_ms = number.to_i
      fail_at(line, "frame budget must be between 8 and 100 milliseconds") unless frame_ms.between?(8, 100)
      min_scale = parse_scalar(scale)
      fail_at(line, "minimum scale must be between 0.5 and 1") unless min_scale&.between?(0.5, 1)

      { "frame_ms" => frame_ms, "min_scale" => min_scale }.freeze
    end

    def parse_scalar(value)
      Float(value, exception: false) if value.bytesize <= 32 && DECIMAL.match?(value)
    end

    def parse_fibers(declarations, tracks)
      targets = {}
      declarations.map do |words, line|
        unless words.length.between?(4, 7) && words[-2] == "->"
          fail_at(line, "expected 'fiber <track> [<track> ...] -> <slot>' with one to four tracks")
        end
        names = words[1...-2]
        names.each do |track|
          fail_at(line, "unknown fiber track #{track.inspect}") unless tracks.key?(track)
          track.freeze
        end
        slot = words.last
        unless SLOT.match?(slot) && !slot.start_with?("gl_") && !slot.include?("__") && !TRACK_RESERVED.include?(slot)
          fail_at(line, "invalid fiber slot #{slot.inspect}")
        end
        fail_at(line, "duplicate fiber slot #{slot.inspect}") if targets.key?(slot)

        targets[slot] = true
        input = names.length == 1 ? { "track" => names.first } : { "tracks" => names.freeze }
        input.merge("slot" => slot.freeze).freeze
      end.freeze
    end

    def parse_tracks(statements, duration_ms, duration_line)
      fail_at(duration_line, "expected at least one animation track") if statements.empty?

      tracks = {}
      last_lines = {}
      statements.each do |words, line|
        name, time, value, ease = parse_key(words, line, duration_ms)
        keys = tracks[name]
        if keys
          fail_at(line, "track #{name.inspect} exceeds #{MAX_KEYS} keys") if keys.length >= MAX_KEYS
          fail_at(line, "times for track #{name.inspect} must be strictly increasing") if time <= keys.last.fetch("at")
        else
          fail_at(line, "scene exceeds #{MAX_TRACKS} tracks") if tracks.length >= MAX_TRACKS
          fail_at(line, "track #{name.inspect} must start at 0 milliseconds") unless time.zero?
          keys = tracks[name] = []
        end
        keys << { "at" => time, "value" => value, "ease" => ease.freeze }.freeze
        last_lines[name] = line
      end

      tracks.each do |name, keys|
        unless keys.last.fetch("at") == duration_ms
          fail_at(last_lines.fetch(name), "track #{name.inspect} must end at #{duration_ms} milliseconds")
        end
        keys.freeze
      end
      tracks.sort.to_h.freeze
    end

    def parse_key(words, line, duration_ms)
      keyword, name, time, value, ease = words
      unless words.length == 5 && keyword == "key"
        fail_at(line, "expected 'key <track> <milliseconds> <value> <linear|smooth|hold>'")
      end
      unless IDENTIFIER.match?(name) && !TRACK_RESERVED.include?(name)
        fail_at(line, "invalid track name #{name.inspect}")
      end
      unless INTEGER.match?(time) && time.to_i <= duration_ms
        fail_at(line, "key time must be an integer between 0 and #{duration_ms} milliseconds")
      end
      scalar = parse_scalar(value)
      unless scalar&.finite? && scalar.abs <= MAX_ABS_VALUE
        fail_at(line, "key value must be a finite number between -#{MAX_ABS_VALUE} and #{MAX_ABS_VALUE}")
      end
      fail_at(line, "unknown easing #{ease.inspect}") unless EASING.include?(ease)

      [ name, time.to_i, scalar, ease ]
    end

    def fail_at(line, message)
      raise CompileError.new(@filename, line, message)
    end
  end

  private_constant :Compiler, :MAX_SOURCE_BYTES, :MAX_DURATION_MS, :MAX_TRACKS, :MAX_FIBERS, :MAX_KEYS, :MAX_ABS_VALUE,
    :IDENTIFIER, :SLOT, :INTEGER, :DECIMAL, :TRACK_RESERVED, :EASING
end

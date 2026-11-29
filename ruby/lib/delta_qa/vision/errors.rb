# What the SDK raises, the same refusals as every Vision SDK: a test rescues each by its class.
module DeltaQa
  module Vision
    # The environment does not let the SDK reach Delta-QA: a variable is missing or wrong — named, never its value.
    class ConfigurationError < StandardError
      attr_reader :variable

      def initialize(message, variable)
        super(message)
        @variable = variable
      end
    end

    # A refusal answered by Delta-QA, or an answer the SDK cannot read: its code, and the ticket to quote. Never the API key.
    class ApiError < StandardError
      attr_reader :status, :code, :ticket, :params

      def initialize(message, status, code = nil, ticket = nil, params = {})
        super(message)
        @status = status
        @code = code
        @ticket = ticket
        @params = params
      end
    end

    # Delta-QA could not be reached: no answer came, the network said why (its cause).
    class UnreachableError < StandardError; end

    # The wait for the result of a closed launch ran out: Delta-QA still compares it; the launch keeps running there.
    class LaunchResultTimeoutError < StandardError
      attr_reader :launch_id

      def initialize(launch_id, timeout_s, last_result)
        last = last_result.nil? ? "" : " (last read: #{last_result})"
        super("Delta-QA has not decided launch #{launch_id} within #{(timeout_s * 1000).to_i} ms#{last}: the launch keeps running on Delta-QA")
        @launch_id = launch_id
      end
    end

    # A resource the page cites could not be read, for another reason than the network: nothing is sent.
    class ResourceUnreadableError < StandardError
      attr_reader :url

      def initialize(url, reason)
        super("The resource #{url} could not be read: #{reason}")
        @url = url
      end
    end

    # A resource is larger than Delta-QA admits in a check: nothing is sent.
    class ResourceTooLargeError < StandardError
      def initialize(url, size, limit)
        super("The resource #{url} weighs #{size} bytes, more than the #{limit} bytes Delta-QA admits")
      end
    end

    # A zone of a check designates no element of the page: nothing is sent.
    class ZoneNotFoundError < StandardError
      def initialize(kind, zone, size)
        at = size.nil? ? "" : " at the size #{size}"
        super("The zone to #{kind} #{zone} designates no element of the page#{at}")
      end
    end

    # The browser of the test is not at a device pixel ratio of 1: Delta-QA compares pages at a device pixel ratio of 1 only. Nothing is sent.
    class UnsupportedDensityError < StandardError
      def initialize(device_pixel_ratio)
        super("The browser of the test is at a device pixel ratio of #{device_pixel_ratio}: Delta-QA compares pages at a device pixel ratio of 1 only" \
              " — give the browser --force-device-scale-factor=1")
      end
    end

    # The browser of the test is not Chrome, Chromium or Edge, the browsers Delta-QA Vision captures a page in: nothing is opened.
    class UnsupportedBrowserError < StandardError
      CODE = "DELTAQA_UNSUPPORTED_BROWSER".freeze

      def initialize(browser)
        super("Delta-QA Vision captures the page in Chrome, Chromium or Edge. This test runs in #{browser}: run it under Chrome.")
      end
    end

    # A check of the Vision test already has this name: the name pairs a check with its reference. Nothing is taken.
    class DuplicateCheckNameError < ArgumentError
      def initialize(name)
        super("The Vision test already has a check named #{name}: give each check of a test its own name")
      end
    end

    # A launch of the Vision test was not passed: a difference awaits a judgment, or Delta-QA failed it.
    class TestFailedError < StandardError
      attr_reader :results

      def initialize(results)
        launches = results.launches.map { |launch| "#{launch.size} #{launch.result}" }.join(", ")
        super("Delta-QA did not pass the Vision test #{results.test_name}: #{launches} — judge it in Delta-QA: #{results.commit_url}")
        @results = results
      end
    end

    # A document of the page was still being received at the page load timeout of the test.
    class DocumentStillReceivingError < StandardError
      attr_reader :document_url

      def initialize(document_url, message)
        super(message)
        @document_url = document_url
      end
    end
  end
end

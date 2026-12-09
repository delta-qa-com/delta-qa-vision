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

require "json"
require "net/http"
require "uri"
require_relative "errors"

module DeltaQa
  module Vision
    # The Vision gate of one Delta-QA server: one method per route of openapi/v1.yaml the SDK calls — the gate of
    # every Vision SDK. The key leaves only in the Authorization header, taken out of every text an error shows.
    class Gate
      API_PATH = "/api/vision/v1".freeze
      API_KEY_VARIABLE = "DELTAQA_API_KEY".freeze
      SERVER_URL_VARIABLE = "DELTAQA_SERVER_URL".freeze
      SAAS_SERVER_URL = "https://api.delta-qa.com".freeze
      KEY_SHOWN_AS = "[API key]".freeze
      HEADER_SAFE = /\A[\x21-\x7e]+\z/

      def self.api_key_of(env)
        variable = API_KEY_VARIABLE
        raise ConfigurationError.new("No Delta-QA API key: set #{variable} to an API key of your workspace — Settings → Workspace → API keys in Delta-QA", variable) unless env.key?(variable)
        key = env[variable]
        raise ConfigurationError.new("#{variable} is set but empty: give it an API key of your workspace", variable) if key.empty?
        unless HEADER_SAFE.match?(key)
          raise ConfigurationError.new("#{variable} holds a character an HTTP header cannot carry (a space, a line break…): give it the key alone",
                                       variable)
        end
        key
      end

      def self.server_url_of(env)
        value = env[SERVER_URL_VARIABLE]
        return SAAS_SERVER_URL if value.nil?
        parsed = begin
          URI.parse(value)
        rescue URI::InvalidURIError
          nil # refused just below, named
        end
        unless parsed.is_a?(URI::HTTP) && parsed.host && !parsed.host.empty?
          raise ConfigurationError.new("#{SERVER_URL_VARIABLE} is not an http(s) address: \"#{value}\" — give the root of the Delta-QA server, " \
                                       "e.g. #{SAAS_SERVER_URL}", SERVER_URL_VARIABLE)
        end
        value.sub(%r{/+\z}, "")
      end

      def self.from_environment(env)
        new(server_url_of(env), api_key_of(env))
      end

      attr_reader :server_url

      def initialize(server_url, api_key)
        @server_url = server_url
        @api_key = api_key
      end

      def inspect
        "#<DeltaQa::Vision::Gate #{@server_url}>"
      end
      alias to_s inspect

      def open_launch(request)
        json(*call("POST", "/launches", JSON.generate(request), "application/json"))
      end

      def declare_resources(sha256)
        json(*call("POST", "/resources/missing", JSON.generate({ "sha256" => sha256 }), "application/json"))["sha256"]
      end

      def send_resource(sha256, content_type, data, url)
        call("PUT", "/resources/#{escape(sha256)}", data, content_type, subject: "the resource #{url}")
        nil
      end

      def add_check(launch_id, request)
        json(*call("POST", "/launches/#{escape(launch_id)}/checks", JSON.generate(request), "application/json"))
      end

      def close_launch(launch_id)
        call("POST", "/launches/#{escape(launch_id)}/close", nil, nil)
        nil
      end

      def read_launch(launch_id, timeout_s)
        json(*call("GET", "/launches/#{escape(launch_id)}", nil, nil, timeout_s: timeout_s))
      end

      def refusal(method, path, status, text, subject)
        about = subject.nil? ? "" : " (#{subject})"
        prefix = "Delta-QA refused #{method} #{path}#{about}: HTTP #{status}"
        body = begin
          JSON.parse(text)
        rescue JSON::ParserError
          nil
        end
        return ApiError.new(shown("#{prefix} — #{text}"), status) unless body.is_a?(Hash) && body["code"].is_a?(String)
        params = body["params"].is_a?(Hash) ? body["params"] : {}
        details = params.empty? ? "" : " #{JSON.generate(params)}"
        meaning = body["message"] ? " — #{body["message"]}" : ""
        ticket = body["ticket"] ? " (ticket #{body["ticket"]})" : ""
        ApiError.new(shown("#{prefix} #{body["code"]}#{meaning}#{details}#{ticket}"), status, body["code"], body["ticket"], params)
      end

      private

      def escape(segment)
        URI.encode_www_form_component(segment).gsub("+", "%20")
      end

      def call(method, path, body, content_type, subject: nil, timeout_s: 300)
        uri = URI.parse("#{@server_url}#{API_PATH}#{path}")
        request = Net::HTTPGenericRequest.new(method, !body.nil?, true, uri.request_uri,
                                              { "Accept" => "application/json", "Authorization" => "Bearer #{@api_key}" })
        request["Content-Type"] = content_type unless content_type.nil?
        request.body = body unless body.nil?
        begin
          response = Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == "https", open_timeout: timeout_s, read_timeout: timeout_s) do |http|
            http.request(request)
          end
        rescue SystemCallError, IOError, SocketError, Timeout::Error, OpenSSL::SSL::SSLError => e
          raise UnreachableError, shown("Delta-QA unreachable: #{method} #{uri} — #{e.message}")
        end
        status = response.code.to_i
        text = (response.body || "").dup.force_encoding("UTF-8")
        raise refusal(method, uri.path, status, text, subject) if status < 200 || status >= 300
        [method, uri.path, status, text]
      end

      def json(method, path, status, text)
        JSON.parse(text)
      rescue JSON::ParserError
        # The parsing error quotes the body, which may echo the key: the message shows the body, the key taken out — never its cause.
        raise ApiError.new(shown("Delta-QA answered #{method} #{path} with HTTP #{status} and a body that is not JSON — #{text}"), status), cause: nil
      end

      def shown(text)
        text.gsub(@api_key, KEY_SHOWN_AS)
      end
    end
  end
end

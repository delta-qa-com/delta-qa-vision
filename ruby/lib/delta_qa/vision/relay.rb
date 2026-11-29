require "base64"
require "digest"
require "json"
require "net/http"
require "openssl"
require "securerandom"
require "uri"
require_relative "errors"

module DeltaQa
  module Vision
    # The relay: the steps every Vision SDK plays, in the same order — those of src/core/ of the JavaScript SDK.
    #
    # The page is taken by the capture script of Delta-QA, which the gem carries as its build compiled it;
    # the relay evaluates its functions, sends the commands of Chromium's protocol they need, reads outside the page
    # what the page cannot read, and talks to the gate. It writes no rule of a page.
    module Relay
      API = "DeltaQaCapture".freeze
      SCRIPT_PATH = File.join(__dir__, "delta-qa-capture.js")

      PageFunction = Struct.new(:params, :body)
      Size = Struct.new(:width, :height) do
        def to_s
          "#{width}x#{height}"
        end
      end
      PageDocument = Struct.new(:url, :depth, :handle)
      PageSnapshot = Struct.new(:url, :title, :html, :engine_styles, :unreadable_canvases)
      ReadResource = Struct.new(:url, :status, :content_type, :data, :sha256)
      Answered = Struct.new(:url, :final_url, :status, :content_type_header, :data)
      TakenPage = Struct.new(:snapshot, :resources, :unreachable, :zones)
      SentCheck = Struct.new(:size, :step, :unreadable_canvases, :unreachable_resources)
      LaunchResult = Struct.new(:size, :launch_id, :result, :is_new, :comparison_url)

      module_function

      # The capture script, read from the gem at the first call.
      def capture_script
        @capture_script ||= begin
          unless File.exist?(SCRIPT_PATH)
            raise "The capture script is not in the gem: run scripts/copy_capture.rb"
          end
          read = File.read(SCRIPT_PATH, encoding: "UTF-8")
          raise "delta-qa-capture.js is not the capture script: it declares no DeltaQaCapture" unless read.include?(API)
          read
        end
      end

      def capture(name)
        PageFunction.new(["args"], "#{capture_script}\nreturn #{API}.#{name}.apply(null, args);")
      end

      def capture_on(name)
        PageFunction.new(%w[element args], "#{capture_script}\nreturn #{API}.#{name}.apply(null, [element].concat(args));")
      end

      def lost_drawings_declaration
        "function (...contexts) {\n#{capture_script}\nreturn #{API}.lostDrawings(contexts);\n}"
      end

      # --- The page ---------------------------------------------------------------------------------------------

      def top_of(documents)
        raise "The adapter listed no top document first: the page has none to take" if documents.empty? || documents[0].depth != 0
        documents[0]
      end

      HELD_CONTEXTS = "delta-qa-vision-held-contexts"

      def take_snapshot(driver)
        session = driver.open_cdp
        begin
          take(driver, session, held_contexts(session))
        ensure
          begin
            # The contexts listed stay held by the page's protocol until their group is released: closing the session
            # releases nothing where the adapter shares the page's own session.
            session.send("Runtime.releaseObjectGroup", { "objectGroup" => HELD_CONTEXTS })
          ensure
            session.close
          end
        end
      end

      # Takes the page, the notes erased from every document on every path — those of a pass that failed halfway included.
      def take(driver, session, contexts)
        snapshot = begin
          refused = in_every_document(driver, "note").flat_map { |result| result || [] }
          documents = driver.documents
          top = top_of(documents)
          unreadable = refused + lost_drawings(session, contexts)
          read = []
          marked = []
          begin
            read_frames(driver, documents, read, marked)
            url = driver.url
            title = driver.title
            html = driver.evaluate(top, capture("serialize"), [read])
          ensure
            unmark(driver, marked)
          end
          engine_styles = driver.evaluate(top, capture("engineStyles"), [])
          PageSnapshot.new(url, title, html, engine_styles, unreadable)
        rescue Exception => e # rubocop:disable Lint/RescueException -- erased on every path, then raised again
          erase_notes_after(driver, e)
          raise
        end
        in_every_document(driver, "eraseNotes")
        snapshot
      end

      # Erases the notes once the take failed: the failure of the take stays the one raised, the erase's is warned.
      def erase_notes_after(driver, failure)
        in_every_document(driver, "eraseNotes")
      rescue StandardError => e # warned beside the failure raised, never dropped
        warn("Delta-QA Vision: erasing the notes of the page also failed, after #{failure.class}: #{e.class}: #{e.message}")
      end

      # Takes the mark off every frame marked, then lets its tag go, even when one refuses: the first failure is raised.
      def unmark(driver, marked)
        failure = nil
        marked.each do |element|
          begin
            driver.evaluate_on(element, capture_on("unmarkFrame"), [])
          rescue StandardError => e # the tag left the page with its document: it carries no mark the page shows
            raise unless driver.page_changing?(e)
          ensure
            let_go(driver, element)
          end
        rescue StandardError => e # every frame is unmarked before the first failure is raised
          failure ||= e
        end
        raise failure unless failure.nil?
      end

      # Lets a frame tag held go; a handle that died with its document has nothing left to let go.
      def let_go(driver, element)
        driver.release(element)
      rescue StandardError => e # a handle of a document the page replaced is gone with it
        raise unless driver.page_changing?(e)
      end

      def held_contexts(session)
        canvas = session.send("Runtime.evaluate", { "expression" => "document.querySelector('canvas') !== null", "returnByValue" => true })["result"]
        return [] unless canvas["value"] == true
        %w[WebGLRenderingContext WebGL2RenderingContext].filter_map do |kind|
          prototype = session.send("Runtime.evaluate", { "expression" => "globalThis.#{kind}?.prototype", "objectGroup" => HELD_CONTEXTS })["result"]["objectId"]
          session.send("Runtime.queryObjects", { "prototypeObjectId" => prototype, "objectGroup" => HELD_CONTEXTS })["objects"]["objectId"] unless prototype.nil?
        end
      end

      def lost_drawings(session, lists)
        return [] if lists.empty?
        named = session.send("Runtime.callFunctionOn", { "objectId" => lists[0], "functionDeclaration" => lost_drawings_declaration,
                                                         "arguments" => lists.map { |one| { "objectId" => one } }, "returnByValue" => true })
        raise "The page refused to name its lost WebGL drawings: #{named["exceptionDetails"]}" unless named["exceptionDetails"].nil?
        named["result"]["value"] || []
      end

      def in_every_document(driver, name)
        documents = driver.documents
        results = [driver.evaluate(top_of(documents), capture(name), name == "note" ? [true] : [])]
        documents.drop(1).each do |document|
          results << driver.evaluate(document, capture(name), [])
        rescue StandardError => e # a frame the page is changing (navigating, removed) is left out of the check
          raise unless driver.page_changing?(e)
        end
        results
      end

      # Reads every frame, the deepest first, and marks its live tag, held in marked until unmark lets it go; the tag of a
      # frame not marked is let go at once.
      def read_frames(driver, documents, read, marked)
        documents.select { |d| d.depth.positive? }.sort_by { |d| -d.depth }.each do |frame|
          element = nil
          kept = false
          begin
            element = driver.host_of(frame)
            html = driver.evaluate(frame, capture("serialize"), [[]])
            next if html == ""
            mark = SecureRandom.uuid
            # An ATTRIBUTE navigates nothing — a srcdoc on the live frame would destroy its widget.
            driver.evaluate_on(element, capture_on("markFrame"), [mark])
            marked << element
            kept = true
            read << { "mark" => mark, "html" => html, "url" => frame.url }
          rescue StandardError => e # a frame the page is changing (navigating, removed) is left out of the check
            raise unless driver.page_changing?(e)
          ensure
            let_go(driver, element) unless element.nil? || kept
          end
        end
      end

      # --- The environment ----------------------------------------------------------------------------------------

      def environment_of(driver)
        driver.evaluate(top_of(driver.documents), capture("environment"), [])
      end

      def require_chromium(driver)
        chromium, name = driver.browser
        raise UnsupportedBrowserError, name unless chromium
      end

      def read_environment(driver)
        require_chromium(driver)
        read = environment_of(driver)
        raise UnsupportedDensityError, read["devicePixelRatio"] unless read["devicePixelRatio"] == 1
        unless read["width"].positive? && read["height"].positive? && read["language"] && !read["language"].empty? && read["timezone"] &&
               !read["timezone"].empty?
          raise "The browser of the test gives no environment to open a launch in: #{read}"
        end
        { "browser" => "CHROMIUM", "width" => read["width"].to_i, "height" => read["height"].to_i, "language" => read["language"],
          "timezone" => read["timezone"], "colorScheme" => read["dark"] ? "DARK" : "LIGHT" }
      end

      def require_page(driver)
        require_chromium(driver)
        density = environment_of(driver)["devicePixelRatio"]
        raise UnsupportedDensityError, density unless density == 1
      end

      # --- The zones ----------------------------------------------------------------------------------------------

      MAX_ZONES = 100

      def designate_zones(driver, ignore, check, size)
        zones = { "ignore" => designate(driver, "ignore", ignore, size), "check" => designate(driver, "check", check, size) }
                .reject { |_, found| found.empty? }
        zones.empty? ? nil : zones
      end

      def designate(driver, kind, designated, size)
        zones = designated.flat_map do |zone|
          described, sets = driver.zone_selector_sets(zone, kind, capture("selectorSets"))
          raise ZoneNotFoundError.new(kind, described, size&.to_s) if sets.empty?
          sets.map do |selector_set|
            raise TypeError, "The zone to #{kind} #{described} designates an element of a frame: a zone is an element of the page itself" if selector_set.nil?
            { "selectorSet" => selector_set }
          end
        end
        raise ArgumentError, "The zones to #{kind} designate #{zones.size} elements, more than the #{MAX_ZONES} Delta-QA admits in a check" if zones.size > MAX_ZONES
        zones
      end

      # --- The resources ------------------------------------------------------------------------------------------

      UNTYPED_BYTES = "application/octet-stream".freeze
      ANIMATED_IMAGE_MESSAGE_TYPE = "image/svg+xml".freeze
      MAX_RESOURCE_BYTES = 31_457_280
      MAX_RESOURCES = 10_000
      COPIED = %w[Image Font].freeze
      NO_COPY = ["Content unavailable", "No resource with given URL found"].freeze
      REDIRECTIONS = [301, 302, 303, 307, 308].freeze
      MAX_REDIRECTIONS = 20
      OUTSIDE_TIMEOUT_S = 30
      UNREACHABLE = Object.new.freeze
      # The types the browser used, by page, as read at its checks: a later check finds the type of a copy the browser no longer lists.
      # Weak by its keys only: the table of a page lives as long as its driver.
      TYPES_SEEN = ObjectSpace::WeakKeyMap.new

      # The SHA-256 of bytes, lowercase hexadecimal — the form the gate compares.
      def sha256_hex(data)
        Digest::SHA256.hexdigest(data)
      end

      # The browser's own copies of the page's images and fonts, read by Chromium's protocol.
      class BrowserView
        attr_reader :session, :types

        def initialize(driver)
          @driver = driver
          @session = driver.open_cdp
          @types = (TYPES_SEEN[driver] ||= {})
          @held = {}
          @received = false
          @enabled = false
          begin
            walk(@session.send("Page.getResourceTree", {})["frameTree"])
          rescue StandardError # the session is closed, then the failure raised
            @session.close
            raise
          end
        end

        def close
          @session.close
        end

        def copy_of(url)
          where = @held[url]
          return nil if where.nil?
          unless @received
            Relay.documents_received(@driver, url)
            @received = true
          end
          begin
            unless @enabled
              # Never disabled after: where the session is the driver's own (ChromeDriver, Ferrum), disabling the Page domain would break the driver.
              @session.send("Page.enable", {})
              @enabled = true
            end
            content = @session.send("Page.getResourceContent", where)
          rescue StandardError => e # the protocol's refusal is read: no copy, or a named failure
            return nil if NO_COPY.any? { |marker| e.message.include?(marker) }
            raise ResourceUnreadableError.new(url, "the browser's copy could not be read — #{e.message}")
          end
          raise ResourceUnreadableError.new(url, "the browser gave its copy as text, not as the bytes it received") unless content["base64Encoded"]
          Base64.strict_decode64(content["content"])
        end

        private

        def walk(tree)
          frame_id = tree["frame"]["id"]
          (tree["resources"] || []).each do |resource|
            address = resource["url"].split("#", 2)[0]
            kind = Relay.base_type(resource["mimeType"] || "")
            @types[address] = kind unless kind.empty?
            if COPIED.include?(resource["type"]) && !resource["failed"] && !resource["canceled"] && !@held.key?(address)
              @held[address] = { "frameId" => frame_id, "url" => resource["url"] }
            end
          end
          (tree["childFrames"] || []).each { |child| walk(child) }
        end
      end

      def documents_received(driver, url)
        driver.documents.each do |document|
          driver.document_received(document)
        rescue DocumentStillReceivingError => e
          raise ResourceUnreadableError.new(url, "the browser gives its copy once every document of the page is received, and the frame " \
                                                 "#{e.document_url} was still receiving its document at the page load timeout — #{e.message}")
        rescue StandardError => e # a document leaving the page is not waited for
          raise unless driver.page_changing?(e)
        end
      end

      def read_resources(driver, engine_styles)
        read = {}
        tried = {}
        unreachable = []
        browser = BrowserView.new(driver)
        top = begin
          read_documents(driver, engine_styles, browser, read, tried, unreachable)
        ensure
          browser.close
        end
        [frozen(driver, top, read.values), unreachable]
      end

      # Reads what every document cites into read, and gives the top document.
      def read_documents(driver, engine_styles, browser, read, tried, unreachable)
        documents = driver.documents
        top = top_of(documents)
        user_agent = environment_of(driver)["userAgent"]
        documents.each do |document|
          cited = driver.evaluate(document, capture("cited"), [document.depth.zero? ? engine_styles : ""])
          following = cited["urls"]
          until following.empty?
            fresh = following.uniq.reject { |url| tried.key?(url) }
            fresh.each { |url| tried[url] = true }
            answered, missed = read_all(driver, document, cited, fresh, browser, user_agent)
            unreachable.concat(missed)
            sheets = []
            answered.each do |answer|
              content_type = typed(answer, browser.types)
              if content_type == "text/css"
                sheets << { "base64" => Base64.strict_encode64(answer.data), "contentType" => answer.content_type_header, "url" => answer.final_url }
              end
              read[answer.url] = [answer, content_type]
            end
            following = sheets.empty? ? [] : driver.evaluate(top, capture("sheetsCited"), [sheets]).flatten(1)
          end
        rescue StandardError => e # a document the page is changing is left, as the snapshot leaves it
          raise unless driver.page_changing?(e)
        end
        top
      end

      def frozen(driver, top, read)
        head = driver.evaluate(top, capture("headBytes"), [])
        may = read.empty? ? [] : driver.evaluate(top, capture("mayBeAnimated"), [read.map { |answer, _| Base64.strict_encode64(answer.data.byteslice(0, head)) }])
        candidates = may.each_index.select { |index| may[index] == true }
        stills = candidates.empty? ? [] : driver.evaluate(top, capture("stills"), [candidates.map { |index| Base64.strict_encode64(read[index][0].data) }])
        still_of = candidates.zip(stills).select { |_, svg| svg.is_a?(String) }.to_h
        read.each_with_index.map do |(answer, content_type), index|
          svg = still_of[index]
          data = svg.nil? ? answer.data : svg.b
          ReadResource.new(answer.url, answer.status, svg.nil? ? content_type : ANIMATED_IMAGE_MESSAGE_TYPE, data, sha256_hex(data))
        end
      end

      def typed(answer, types)
        from_site = base_type(answer.content_type_header)
        return from_site unless from_site.empty?
        types[answer.url] || types[answer.final_url]
      end

      def base_type(header)
        header.split(";", 2)[0].to_s.strip.downcase
      end

      def origin_of(url)
        parsed = URI.parse(url)
        default = parsed.port.nil? || parsed.port == parsed.default_port
        "#{parsed.scheme}://#{parsed.host}#{default ? "" : ":#{parsed.port}"}"
      end

      def read_all(driver, document, cited, urls, browser, user_agent)
        read = []
        read_again = []
        urls.each do |url|
          data = browser.copy_of(url)
          if data.nil?
            read_again << url
          else
            add(read, kept(url, url, 200, "", data))
          end
        end
        own, by_request = read_again.partition { |url| origin_of(url) == cited["origin"] }
        (own.empty? ? [] : driver.evaluate(document, capture("readInPage"), [own])).each do |answer|
          raise ResourceUnreadableError.new(answer["url"], "the page's fetch failed — #{answer["failure"]}") if answer.key?("failure")
          if answer.key?("refused") || answer.key?("redirected")
            # Refused by the page (its Content Security Policy, or the network), or redirected: read outside the page.
            by_request << answer["url"]
            next
          end
          add(read, kept(answer["url"], answer["url"], answer["status"].to_i, answer["contentType"], Base64.strict_decode64(answer["base64"])))
        end
        unreachable = []
        by_request.each do |url|
          answer = read_outside(browser.session, user_agent, url, cited["url"])
          if answer.equal?(UNREACHABLE)
            unreachable << url
          else
            add(read, answer)
          end
        end
        [read, unreachable]
      end

      # Reads an address outside the page as the browser would ask for it: its cookies, its user agent, the Referer of its policy.
      def read_outside(session, user_agent, url, referrer)
        address = url
        raise ResourceUnreadableError.new(url, "only an http(s) address is read outside the page") unless http?(address)
        (MAX_REDIRECTIONS + 1).times do
          uri = URI.parse(address)
          request = Net::HTTP::Get.new(uri.request_uri, { "User-Agent" => user_agent })
          cookie = cookie_header(session, address)
          request["Cookie"] = cookie unless cookie.empty?
          referer = referer_of(referrer, address)
          request["Referer"] = referer unless referer.nil?
          begin
            response, body = get(uri, request, url)
          rescue SocketError, SystemCallError, OpenSSL::SSL::SSLError
            return UNREACHABLE
          rescue Late, Timeout::Error
            raise ResourceUnreadableError.new(url, "the SDK's request failed — no whole answer within #{OUTSIDE_TIMEOUT_S * 1000} ms")
          rescue IOError => e
            raise ResourceUnreadableError.new(url, "the SDK's request failed — #{e.message}")
          end
          status = response.code.to_i
          location = response["location"]
          if REDIRECTIONS.include?(status) && !location.nil?
            address = URI.join(address, location).to_s
            raise ResourceUnreadableError.new(url, "redirected outside http(s), to #{address}") unless http?(address)
            next
          end
          return kept(url, address, status, response["content-type"] || "", body)
        end
        raise ResourceUnreadableError.new(url, "more than #{MAX_REDIRECTIONS} redirections, the last to #{address}")
      end

      # The whole answer of an address did not come within the deadline of its read.
      class Late < StandardError; end

      # One GET, never redirected: its response and its body. The body is read in chunks, cut beyond the size Delta-QA
      # admits; the whole exchange, from the connection to the last byte, is bounded by one deadline.
      def get(uri, request, url)
        deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + OUTSIDE_TIMEOUT_S
        Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == "https", open_timeout: OUTSIDE_TIMEOUT_S,
                                            read_timeout: OUTSIDE_TIMEOUT_S) do |http|
          http.read_timeout = remaining(deadline)
          http.request(request) do |response|
            declared = response.content_length
            raise ResourceTooLargeError.new(url, declared, MAX_RESOURCE_BYTES) if !declared.nil? && declared > MAX_RESOURCE_BYTES
            body = "".b
            response.read_body do |chunk|
              body << chunk.b
              raise ResourceTooLargeError.new(url, body.bytesize, MAX_RESOURCE_BYTES) if body.bytesize > MAX_RESOURCE_BYTES
              # Each read waits only the time left.
              http.read_timeout = remaining(deadline)
            end
            return [response, body]
          end
        end
      end

      def remaining(deadline)
        left = deadline - Process.clock_gettime(Process::CLOCK_MONOTONIC)
        raise Late unless left.positive?
        left
      end

      def http?(address)
        %w[http https].include?(URI.parse(address).scheme)
      end

      # The Cookie header the browser would send: its cookies for the address, the longest path first (RFC 6265 § 5.4), then by name.
      def cookie_header(session, address)
        cookies = session.send("Network.getCookies", { "urls" => [address] })["cookies"]
        cookies.sort_by { |c| [-(c["path"] || "").length, c["name"] || ""] }
               .map { |c| c["name"] == "" ? c["value"] : "#{c["name"]}=#{c["value"]}" }.join("; ")
      end

      # The Referer of the browser's default policy (strict-origin-when-cross-origin).
      def referer_of(document_url, target)
        source = URI.parse(document_url)
        return nil unless %w[http https].include?(source.scheme)
        return nil if source.scheme == "https" && URI.parse(target).scheme == "http"
        return document_url.split("#", 2)[0] if origin_of(document_url) == origin_of(target)
        "#{origin_of(document_url)}/"
      end

      def kept(url, final_url, status, content_type_header, data)
        return nil if status < 200 || status >= 300 || data.empty?
        Answered.new(url, final_url, status, content_type_header, data)
      end

      def add(read, answer)
        read << answer unless answer.nil?
      end

      def send_missing(gate, resources)
        return 0 if resources.empty?
        raise ArgumentError, "The page cites #{resources.size} resources, more than the #{MAX_RESOURCES} a check admits" if resources.size > MAX_RESOURCES
        by_hash = {}
        resources.each do |resource|
          raise ResourceTooLargeError.new(resource.url, resource.data.bytesize, MAX_RESOURCE_BYTES) if resource.data.bytesize > MAX_RESOURCE_BYTES
          by_hash[resource.sha256] ||= resource
        end
        missing = gate.declare_resources(by_hash.keys)
        missing.each do |digest|
          resource = by_hash.fetch(digest)
          gate.send_resource(digest, resource.content_type || UNTYPED_BYTES, resource.data, resource.url)
        end
        missing.size
      end

      def cited_entry(resource)
        entry = { "url" => resource.url, "method" => "GET", "requestBodyHash" => "", "status" => resource.status }
        entry["contentType"] = resource.content_type unless resource.content_type.nil?
        entry["sha256"] = resource.sha256
        entry
      end

      # --- The launches -------------------------------------------------------------------------------------------

      RESULT_TIMEOUT_S = 15 * 60
      POLL_INTERVAL_S = 2

      def take_page(driver, ignore, check, size)
        require_page(driver)
        zones = designate_zones(driver, ignore, check, size)
        snapshot = take_snapshot(driver)
        resources, unreachable = read_resources(driver, snapshot.engine_styles)
        TakenPage.new(snapshot, resources, unreachable, zones)
      end

      def commit_url(result, commit)
        suffix = "/comparisons/#{result.launch_id}"
        unless result.comparison_url.end_with?(suffix)
          raise "Delta-QA gave launch #{result.launch_id} the comparison address #{result.comparison_url}, not <app>#{suffix}: " \
                "the SDK cannot compose the link of commit #{commit}"
        end
        "#{result.comparison_url.delete_suffix(suffix)}/ci/commit/#{URI.encode_www_form_component(commit).gsub("+", "%20")}"
      end

      def require_sizes(sizes)
        raise ArgumentError, "sizes is empty: declare at least one size, or leave sizes out to take the page at its own size" if sizes.empty?
        seen = {}
        sizes.each do |size|
          raise ArgumentError, "A size is two whole numbers of CSS points above 0, got #{size}" unless size.width.positive? && size.height.positive?
          raise ArgumentError, "The size #{size} is declared twice: each size is one launch" if seen.key?(size)
          seen[size] = true
        end
      end

      # The launches of a Vision test: one per size, the page at its own size when none is declared.
      class Launches
        def self.open(gate, driver, request, sizes)
          Relay.require_sizes(sizes) unless sizes.nil?
          environment = Relay.read_environment(driver)
          sent = request.dup
          sent.delete("baseBranch") if sent["baseBranch"].nil? || sent["baseBranch"] == sent["branch"]
          launches = (sizes || [Size.new(environment["width"], environment["height"])]).map do |size|
            opening = sent.merge("environment" => environment.merge("width" => size.width, "height" => size.height))
            [size, gate.open_launch(opening)["launchId"]]
          end
          new(gate, launches, !sizes.nil?)
        end

        def initialize(gate, launches, resizes)
          @gate = gate
          @launches = launches
          @resizes = resizes
        end

        def check(driver, name, ignore, check)
          if @resizes
            before = driver.viewport
            taken = []
            begin
              @launches.each do |size, _|
                driver.resize(size)
                taken << Relay.take_page(driver, ignore, check, size)
              end
            ensure
              driver.resize(before)
            end
          else
            taken = [Relay.take_page(driver, ignore, check, nil)]
          end
          unique = {}
          taken.each { |page| page.resources.each { |resource| unique[resource.sha256] ||= resource } }
          Relay.send_missing(@gate, unique.values)
          @launches.zip(taken).map do |(size, launch_id), page|
            request = { "name" => name, "url" => page.snapshot.url, "title" => page.snapshot.title, "html" => page.snapshot.html,
                        "engineStyles" => page.snapshot.engine_styles, "resources" => page.resources.map { |r| Relay.cited_entry(r) } }
            request["zones"] = page.zones unless page.zones.nil?
            added = @gate.add_check(launch_id, request)
            SentCheck.new(size, added["step"].to_i, page.snapshot.unreadable_canvases, page.unreachable)
          end
        end

        def close
          @launches.each do |_, launch_id|
            @gate.close_launch(launch_id)
          rescue ApiError => e
            raise unless e.code == "LAUNCH_CLOSED"
            # Already closed by Delta-QA: its result is read the same way.
          end
          @launches.map do |size, launch_id|
            read = wait_for_result(launch_id)
            LaunchResult.new(size, launch_id, read["result"], read["isNew"] == true, read["comparisonUrl"])
          end
        end

        private

        def wait_for_result(launch_id)
          deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + RESULT_TIMEOUT_S
          last = nil
          loop do
            remaining = deadline - Process.clock_gettime(Process::CLOCK_MONOTONIC)
            raise LaunchResultTimeoutError.new(launch_id, RESULT_TIMEOUT_S, last) if remaining <= 0
            read = @gate.read_launch(launch_id, remaining)
            last = read["result"]
            return read unless last == "RUNNING"
            sleep([POLL_INTERVAL_S, [deadline - Process.clock_gettime(Process::CLOCK_MONOTONIC), 0].max].min)
          end
        end
      end
    end
  end
end

<?php
/**
 * Plugin Name: Sunseekers CRM Direct Bridge
 * Plugin URI:  https://sunseekerstours.com
 * Description: Directly connects WordPress forms & WP Travel Engine tour enquiries/bookings on sunseekerstours.com to Sunseekers CRM in real time, relays CRM notification emails via WordPress wp_mail(), and can seamlessly serve the live Next.js Sunseekers website (replacing WP Travel Engine & front-end theme) with automatic updates.
 * Version:     2.0.0
 * Author:      Sunseekers Tours Engineering
 * License:     GPL-2.0+
 */

if (!defined('ABSPATH')) {
    exit;
}

if (file_exists(__DIR__ . '/sunseekers-crm-config.php')) {
    require_once __DIR__ . '/sunseekers-crm-config.php';
}

class Sunseekers_CRM_Bridge {
    const OPTION_ENDPOINT    = 'sst_crm_webhook_url';
    const OPTION_SECRET      = 'sst_crm_webhook_secret';
    const OPTION_ENABLED     = 'sst_crm_bridge_enabled';
    const OPTION_JS_FALLBACK = 'sst_crm_js_fallback_enabled';
    const OPTION_LOGS        = 'sst_crm_recent_logs';
    const OPTION_SITE_MODE   = 'sst_crm_site_proxy_mode';
    const OPTION_SITE_ORIGIN = 'sst_crm_site_proxy_origin';
    const OPTION_SITE_PATHS  = 'sst_crm_site_proxy_paths';

    const DEFAULT_ENDPOINT    = 'https://sunseekers-api-69-62-106-189.sslip.io/api/v1/jetpack-crm/webhook';
    const DEFAULT_SITE_ORIGIN = 'https://sunseekers-site-69-62-106-189.sslip.io';
    const DEFAULT_SITE_PATHS  = '/calendar-2027, /campaign';

    public function __construct() {
        // Admin UI
        add_action('admin_menu', array($this, 'register_admin_menu'));
        add_action('admin_init', array($this, 'register_settings'));
        add_action('admin_post_sst_crm_send_test', array($this, 'handle_test_submission'));

        // Authenticated REST API Mail Relay (lets Sunseekers CRM send emails via WordPress wp_mail())
        add_action('rest_api_init', array($this, 'register_rest_routes'));

        // Optional Next.js Website Reverse-Proxy Bridge (replaces WP Travel Engine & front-end when enabled)
        add_action('init', array($this, 'maybe_proxy_nextjs_assets'), 0);
        add_action('template_redirect', array($this, 'maybe_proxy_public_page'), 0);

        if (!$this->is_enabled()) {
            return;
        }

        // 1. WP Travel Engine — Trip Enquiries
        add_action('wte_after_enquiry_created', array($this, 'capture_wte_enquiry'), 20, 1);
        add_action('wp_travel_engine_after_enquiry_sent', array($this, 'capture_wte_legacy_enquiry'), 20, 1);

        // 2. WP Travel Engine — Trip Bookings
        add_action('wp_travel_engine_after_booking_process_completed', array($this, 'capture_wte_booking'), 20, 1);
        add_action('wptravelengine_after_booking_created', array($this, 'capture_wte_booking'), 20, 1);

        // 3. Elementor Pro Forms
        add_action('elementor_pro/forms/new_record', array($this, 'capture_elementor_form'), 20, 2);

        // 4. Contact Form 7
        add_action('wpcf7_mail_sent', array($this, 'capture_cf7_form'), 20, 1);

        // 5. WPForms
        add_action('wpforms_process_complete', array($this, 'capture_wpforms'), 20, 4);

        // 6. Gravity Forms
        add_action('gform_after_submission', array($this, 'capture_gravity_form'), 20, 2);

        // 7. Fluent Forms
        add_action('fluentform/submission_inserted', array($this, 'capture_fluent_form'), 20, 3);

        // 8. Universal server-proxied JS fallback (catches ElementsKit / Jetpack Forms / Custom HTML forms)
        if ($this->is_js_fallback_enabled()) {
            add_action('wp_footer', array($this, 'render_frontend_listener'), 99);
            add_action('wp_ajax_sst_crm_js_capture', array($this, 'handle_js_ajax_capture'));
            add_action('wp_ajax_nopriv_sst_crm_js_capture', array($this, 'handle_js_ajax_capture'));
        }
    }

    public function get_endpoint() {
        $val = trim((string) get_option(self::OPTION_ENDPOINT, ''));
        if ($val !== '') {
            return $val;
        }
        if (defined('SST_CRM_DEFAULT_ENDPOINT') && SST_CRM_DEFAULT_ENDPOINT) {
            return SST_CRM_DEFAULT_ENDPOINT;
        }
        return self::DEFAULT_ENDPOINT;
    }

    public function get_secret() {
        $val = trim((string) get_option(self::OPTION_SECRET, ''));
        if ($val !== '') {
            return $val;
        }
        if (defined('SST_CRM_DEFAULT_SECRET') && SST_CRM_DEFAULT_SECRET) {
            return SST_CRM_DEFAULT_SECRET;
        }
        return '';
    }

    public function is_enabled() {
        return get_option(self::OPTION_ENABLED, '1') === '1';
    }

    public function is_js_fallback_enabled() {
        return get_option(self::OPTION_JS_FALLBACK, '1') === '1';
    }

    public function get_site_mode() {
        $mode = get_option(self::OPTION_SITE_MODE, 'off');
        return in_array($mode, array('off', 'selective', 'full'), true) ? $mode : 'off';
    }

    public function get_site_origin() {
        $origin = trim((string) get_option(self::OPTION_SITE_ORIGIN, ''));
        if ($origin !== '') {
            return untrailingslashit($origin);
        }
        return self::DEFAULT_SITE_ORIGIN;
    }

    public function get_site_paths() {
        $raw = (string) get_option(self::OPTION_SITE_PATHS, self::DEFAULT_SITE_PATHS);
        $parts = array_filter(array_map('trim', explode(',', $raw)));
        $normalized = array();
        foreach ($parts as $p) {
            if ($p === '') {
                continue;
            }
            $normalized[] = '/' . ltrim($p, '/');
        }
        return $normalized;
    }

    /**
     * Send normalized lead payload to Sunseekers CRM Backend
     */
    public function send_to_crm(array $payload, $blocking = false) {
        $endpoint = $this->get_endpoint();
        $secret   = $this->get_secret();

        if (empty($endpoint) || empty($secret)) {
            $this->append_log($payload, 0, 'Skipped: Missing endpoint or webhook secret');
            return new WP_Error('missing_config', 'Sunseekers CRM endpoint or secret not configured.');
        }

        $payload['_source_bridge']     = 'sunseekers-wp-bridge';
        $payload['_skip_jetpack_echo'] = true;
        $payload['site_url']           = home_url();
        if (empty($payload['page_url']) && !empty($_SERVER['HTTP_REFERER'])) {
            $payload['page_url'] = esc_url_raw(wp_unslash($_SERVER['HTTP_REFERER']));
        }

        $response = wp_remote_post($endpoint, array(
            'method'      => 'POST',
            'timeout'     => $blocking ? 15 : 8,
            'redirection' => 2,
            'httpversion' => '1.1',
            'blocking'    => $blocking,
            'headers'     => array(
                'Content-Type'                => 'application/json; charset=utf-8',
                'x-sunseekers-webhook-secret' => $secret,
                'x-jetpack-webhook-secret'    => $secret,
            ),
            'body'        => wp_json_encode($payload),
        ));

        if (is_wp_error($response)) {
            $this->append_log($payload, 0, $response->get_error_message());
            return $response;
        }

        $code = $blocking ? (int) wp_remote_retrieve_response_code($response) : 202;
        $body = $blocking ? wp_remote_retrieve_body($response) : 'Dispatched asynchronously';
        $this->append_log($payload, $code, $body);

        return $response;
    }

    private function append_log(array $payload, $status_code, $detail) {
        $logs = get_option(self::OPTION_LOGS, array());
        if (!is_array($logs)) {
            $logs = array();
        }
        array_unshift($logs, array(
            'time'   => current_time('mysql'),
            'form'   => isset($payload['form_name']) ? (string) $payload['form_name'] : 'WordPress Form',
            'email'  => isset($payload['email']) ? (string) $payload['email'] : '',
            'phone'  => isset($payload['phone']) ? (string) $payload['phone'] : '',
            'status' => $status_code,
            'detail' => substr((string) $detail, 0, 180),
        ));
        update_option(self::OPTION_LOGS, array_slice($logs, 0, 15), false);
    }

    /**
     * 1. WP Travel Engine — Enquiry Hook (post_id)
     */
    public function capture_wte_enquiry($post_id) {
        $form_data = get_post_meta($post_id, 'wte_enquiry_form_data', true);
        $legacy    = get_post_meta($post_id, 'wp_travel_engine_setting', true);

        $data = array();
        if (is_array($form_data)) {
            $data = array_merge($data, $form_data);
        }
        if (is_array($legacy) && isset($legacy['enquiry']) && is_array($legacy['enquiry'])) {
            $data = array_merge($data, $legacy['enquiry']);
        }
        if (!empty($_POST) && is_array($_POST)) {
            foreach ($_POST as $k => $v) {
                if (is_scalar($v) && strpos($k, 'nonce') === false && strpos($k, 'action') === false) {
                    $data[sanitize_key($k)] = sanitize_text_field(wp_unslash($v));
                }
            }
        }

        $trip_id    = isset($data['package_id']) ? (int) $data['package_id'] : (isset($data['pid']) ? (int) $data['pid'] : 0);
        $trip_title = $trip_id ? get_the_title($trip_id) : '';
        if (!$trip_title && !empty($data['package_name'])) {
            $trip_title = sanitize_text_field($data['package_name']);
        }

        $payload = array_merge($data, array(
            'form_name'    => 'WP Travel Engine Enquiry',
            'trip_title'   => $trip_title,
            'package_name' => $trip_title,
            'tags'         => array('WP_TRAVEL_ENGINE', 'TOUR_ENQUIRY'),
        ));

        $this->send_to_crm($payload, false);
    }

    public function capture_wte_legacy_enquiry($post_data) {
        if (!is_array($post_data)) {
            return;
        }
        $payload = array();
        foreach ($post_data as $k => $v) {
            if (is_scalar($v)) {
                $payload[sanitize_key($k)] = sanitize_text_field(wp_unslash($v));
            }
        }
        $payload['form_name'] = 'WP Travel Engine Enquiry';
        $payload['tags']      = array('WP_TRAVEL_ENGINE', 'TOUR_ENQUIRY');
        $this->send_to_crm($payload, false);
    }

    /**
     * 2. WP Travel Engine — Trip Booking Completed
     */
    public function capture_wte_booking($booking_id) {
        $billing    = get_post_meta($booking_id, 'wptravelengine_billing_details', true);
        $old_meta   = get_post_meta($booking_id, 'wp_travel_engine_booking_setting', true);
        $order_trip = get_post_meta($booking_id, 'order_trips', true);

        $fname = '';
        $lname = '';
        $email = '';
        $phone = '';
        $country = '';

        if (is_array($billing)) {
            $fname   = isset($billing['fname']) ? $billing['fname'] : '';
            $lname   = isset($billing['lname']) ? $billing['lname'] : '';
            $email   = isset($billing['email']) ? $billing['email'] : '';
            $phone   = isset($billing['phone']) ? $billing['phone'] : '';
            $country = isset($billing['country']) ? $billing['country'] : '';
        } elseif (is_array($old_meta) && isset($old_meta['place_order']['booking'])) {
            $b       = $old_meta['place_order']['booking'];
            $fname   = isset($b['fname']) ? $b['fname'] : '';
            $lname   = isset($b['lname']) ? $b['lname'] : '';
            $email   = isset($b['email']) ? $b['email'] : '';
            $phone   = isset($b['phone']) ? $b['phone'] : '';
            $country = isset($b['country']) ? $b['country'] : '';
        }

        $trip_title = '';
        $trip_date  = '';
        $pax        = '';
        if (is_array($order_trip)) {
            $first_trip = reset($order_trip);
            if (is_array($first_trip)) {
                $trip_title = isset($first_trip['title']) ? $first_trip['title'] : '';
                $trip_date  = isset($first_trip['datetime']) ? $first_trip['datetime'] : '';
                if (!empty($first_trip['pax']) && is_array($first_trip['pax'])) {
                    $pax = array_sum(array_map('intval', $first_trip['pax'])) . ' Travelers';
                }
            }
        }

        $this->send_to_crm(array(
            'form_name'  => 'WP Travel Engine Booking #' . intval($booking_id),
            'firstName'  => sanitize_text_field($fname),
            'lastName'   => sanitize_text_field($lname),
            'email'      => sanitize_email($email),
            'phone'      => sanitize_text_field($phone),
            'country'    => sanitize_text_field($country),
            'trip_title' => sanitize_text_field($trip_title),
            'trip_date'  => sanitize_text_field($trip_date),
            'guests'     => sanitize_text_field($pax),
            'tags'       => array('WP_TRAVEL_ENGINE', 'TOUR_BOOKING'),
        ), false);
    }

    /**
     * 3. Elementor Pro Forms
     */
    public function capture_elementor_form($record, $handler) {
        if (!is_object($record) || !method_exists($record, 'get')) {
            return;
        }
        $form_name  = $record->get_form_settings('form_name');
        $raw_fields = $record->get('fields');
        $payload    = array(
            'form_name' => $form_name ? 'Elementor: ' . $form_name : 'Elementor Form',
            'tags'      => array('ELEMENTOR_FORM'),
        );

        if (is_array($raw_fields)) {
            foreach ($raw_fields as $id => $field) {
                $val   = isset($field['value']) && is_scalar($field['value']) ? (string) $field['value'] : '';
                $title = isset($field['title']) && is_scalar($field['title']) ? (string) $field['title'] : '';
                if ($val !== '') {
                    $payload[sanitize_key($id)] = sanitize_textarea_field($val);
                    if ($title !== '') {
                        $payload[strtolower(trim($title))] = sanitize_textarea_field($val);
                    }
                }
            }
        }

        $this->send_to_crm($payload, false);
    }

    /**
     * 4. Contact Form 7
     */
    public function capture_cf7_form($contact_form) {
        if (!class_exists('WPCF7_Submission')) {
            return;
        }
        $submission = WPCF7_Submission::get_instance();
        if (!$submission) {
            return;
        }
        $posted  = $submission->get_posted_data();
        $payload = array(
            'form_name' => 'CF7: ' . $contact_form->title(),
            'tags'      => array('CF7_FORM'),
        );
        if (is_array($posted)) {
            foreach ($posted as $k => $v) {
                if (strpos($k, '_wpcf7') === 0) {
                    continue;
                }
                if (is_array($v)) {
                    $v = implode(', ', $v);
                }
                if (is_scalar($v)) {
                    $payload[$k] = sanitize_textarea_field((string) $v);
                }
            }
        }
        $this->send_to_crm($payload, false);
    }

    /**
     * 5. WPForms
     */
    public function capture_wpforms($fields, $entry, $form_data, $entry_id) {
        $title   = isset($form_data['settings']['form_title']) ? $form_data['settings']['form_title'] : 'WPForms';
        $payload = array(
            'form_name' => 'WPForms: ' . $title,
            'tags'      => array('WPFORMS'),
        );
        if (is_array($fields)) {
            foreach ($fields as $field) {
                $name = isset($field['name']) ? strtolower(trim($field['name'])) : '';
                $val  = isset($field['value']) ? (string) $field['value'] : '';
                if ($name !== '' && $val !== '') {
                    $payload[$name] = sanitize_textarea_field($val);
                }
            }
        }
        $this->send_to_crm($payload, false);
    }

    /**
     * 6. Gravity Forms
     */
    public function capture_gravity_form($entry, $form) {
        $title   = isset($form['title']) ? $form['title'] : 'Gravity Form';
        $payload = array(
            'form_name' => 'Gravity Form: ' . $title,
            'tags'      => array('GRAVITY_FORM'),
        );
        if (!empty($form['fields']) && is_array($form['fields'])) {
            foreach ($form['fields'] as $field) {
                $id    = is_object($field) ? (string) $field->id : (string) $field['id'];
                $label = is_object($field) ? (string) $field->label : (string) $field['label'];
                $val   = isset($entry[$id]) && is_scalar($entry[$id]) ? (string) $entry[$id] : '';
                if ($label !== '' && $val !== '') {
                    $payload[strtolower(trim($label))] = sanitize_textarea_field($val);
                }
            }
        }
        $this->send_to_crm($payload, false);
    }

    /**
     * 7. Fluent Forms
     */
    public function capture_fluent_form($insert_id, $form_data, $form) {
        if (!is_array($form_data)) {
            return;
        }
        $title   = is_object($form) && isset($form->title) ? $form->title : 'Fluent Form';
        $payload = array(
            'form_name' => 'Fluent Form: ' . $title,
            'tags'      => array('FLUENT_FORM'),
        );
        foreach ($form_data as $k => $v) {
            if (is_array($v)) {
                $v = implode(' ', array_filter($v, 'is_scalar'));
            }
            if (is_scalar($v)) {
                $payload[$k] = sanitize_textarea_field((string) $v);
            }
        }
        $this->send_to_crm($payload, false);
    }

    /**
     * 8. Universal Frontend Form Fallback (ElementsKit, Jetpack Blocks, Custom Forms)
     * Proxied through WP admin-ajax so the webhook secret never leaves the server.
     */
    public function render_frontend_listener() {
        if (is_admin()) {
            return;
        }
        $ajax_url = esc_url(admin_url('admin-ajax.php'));
        $nonce    = wp_create_nonce('sst_crm_js_nonce');
        ?>
        <script id="sunseekers-crm-bridge-js">
        (function(){
          var ajaxUrl = <?php echo wp_json_encode($ajax_url); ?>;
          var nonce = <?php echo wp_json_encode($nonce); ?>;
          document.addEventListener('submit', function(ev){
            try {
              var form = ev.target;
              if (!form || form.tagName !== 'FORM') return;
              var role = (form.getAttribute('role') || '').toLowerCase();
              var cls = (form.className || '').toLowerCase();
              var act = (form.getAttribute('action') || '').toLowerCase();
              if (role === 'search' || cls.indexOf('search') !== -1 || cls.indexOf('login') !== -1 || cls.indexOf('comment') !== -1 || act.indexOf('wp-login') !== -1) return;

              var fd = new FormData(form);
              var data = {};
              var hasContact = false;
              fd.forEach(function(val, key){
                if (typeof val !== 'string' || !val.trim()) return;
                var k = key.toLowerCase();
                if (k.indexOf('password') !== -1 || k.indexOf('nonce') !== -1 || k === '_wp_http_referer') return;
                data[key] = val.trim();
                if (/@/.test(val) || k.indexOf('email') !== -1 || k.indexOf('phone') !== -1 || k.indexOf('tel') !== -1 || k.indexOf('contact') !== -1) {
                  hasContact = true;
                }
              });
              if (!hasContact) return;

              data.page_url = window.location.href;
              data.form_name = form.getAttribute('name') || form.getAttribute('aria-label') || document.title || 'Website Form';

              var body = new URLSearchParams();
              body.append('action', 'sst_crm_js_capture');
              body.append('_ajax_nonce', nonce);
              body.append('payload', JSON.stringify(data));

              if (navigator.sendBeacon) {
                navigator.sendBeacon(ajaxUrl, body);
              } else {
                fetch(ajaxUrl, { method: 'POST', body: body, keepalive: true, credentials: 'same-origin' });
              }
            } catch (e) {}
          }, true);
        })();
        </script>
        <?php
    }

    public function handle_js_ajax_capture() {
        check_ajax_referer('sst_crm_js_nonce');
        $raw = isset($_POST['payload']) ? wp_unslash($_POST['payload']) : '';
        $decoded = json_decode($raw, true);
        if (!is_array($decoded)) {
            wp_send_json_error('Invalid payload');
        }
        $clean = array();
        foreach ($decoded as $k => $v) {
            if (is_scalar($v)) {
                $clean[sanitize_text_field((string) $k)] = sanitize_textarea_field((string) $v);
            }
        }
        $clean['tags'] = array('WP_FRONTEND_CAPTURE');
        $this->send_to_crm($clean, false);
        wp_send_json_success();
    }

    /**
     * Authenticated WordPress REST Mail Relay (reuses the exact same wp_mail() engine Jetpack CRM uses)
     */
    public function register_rest_routes() {
        register_rest_route('sunseekers-crm/v1', '/mail-status', array(
            'methods'             => 'GET',
            'callback'            => array($this, 'rest_mail_status'),
            'permission_callback' => array($this, 'verify_rest_secret'),
        ));

        register_rest_route('sunseekers-crm/v1', '/send-mail', array(
            'methods'             => 'POST',
            'callback'            => array($this, 'rest_send_mail'),
            'permission_callback' => array($this, 'verify_rest_secret'),
        ));
    }

    public function verify_rest_secret($request) {
        $expected = $this->get_secret();
        if (empty($expected)) {
            return new WP_Error('sst_no_secret', 'Webhook secret not configured on WordPress.', array('status' => 403));
        }
        $provided = $request->get_header('x-sunseekers-webhook-secret');
        if (empty($provided)) {
            $provided = $request->get_header('x-jetpack-webhook-secret');
        }
        if (empty($provided) || !hash_equals($expected, (string) $provided)) {
            return new WP_Error('sst_forbidden', 'Invalid webhook secret.', array('status' => 403));
        }
        return true;
    }

    public function rest_mail_status() {
        $resp = rest_ensure_response(array(
            'ok'                => true,
            'version'           => '1.2.0',
            'site'              => home_url(),
            'mailer'            => 'wp_mail',
            'admin_email'       => sanitize_email((string) get_option('admin_email')),
            'recent_mail_error' => get_option('sst_crm_last_mail_error', null),
        ));
        $resp->header('Cache-Control', 'no-store, no-cache, must-revalidate');
        return $resp;
    }

    public function rest_send_mail($request) {
        $params   = $request->get_json_params();
        if (!is_array($params)) {
            $params = $request->get_params();
        }

        $raw_to = isset($params['to']) ? $params['to'] : '';
        $to_list = is_array($raw_to) ? $raw_to : explode(',', (string) $raw_to);
        $recipients = array();
        foreach ($to_list as $addr) {
            $clean = sanitize_email(trim((string) $addr));
            if ($clean && is_email($clean)) {
                $host = strtolower((string) substr(strrchr($clean, '@') ?: '', 1));
                if ($host && substr($host, -6) !== '.local' && $host !== 'localhost') {
                    $recipients[] = $clean;
                }
            }
        }
        $recipients = array_values(array_unique($recipients));

        if (empty($recipients)) {
            return new WP_Error('sst_invalid_to', 'No valid deliverable recipient email addresses provided.', array('status' => 400));
        }

        $subject = isset($params['subject']) ? sanitize_text_field((string) $params['subject']) : 'Sunseekers CRM Notification';
        $html    = isset($params['html']) ? (string) $params['html'] : '';
        $text    = isset($params['text']) ? (string) $params['text'] : '';
        $body    = $html !== '' ? $html : nl2br(esc_html($text));

        // Choose a clean domain-aligned From address (never bare wordpress@) unless an SMTP plugin forces its own
        $site_host = strtolower((string) parse_url(home_url(), PHP_URL_HOST));
        $site_host = preg_replace('/^www\./', '', $site_host);
        $wp_admin  = sanitize_email((string) get_option('admin_email'));
        $admin_host = strtolower((string) substr(strrchr($wp_admin, '@') ?: '', 1));

        $fallback_from_email = ($wp_admin && is_email($wp_admin) && $admin_host === $site_host)
            ? $wp_admin
            : ('info@' . ($site_host ?: 'sunseekerstours.com'));

        $requested_from = isset($params['from']) ? trim((string) $params['from']) : '';
        if (preg_match('/<([^>]+)>/', $requested_from, $m)) {
            $req_email = sanitize_email($m[1]);
        } else {
            $req_email = sanitize_email($requested_from);
        }
        $req_host = strtolower((string) substr(strrchr($req_email, '@') ?: '', 1));
        $sender_email = ($req_email && is_email($req_email) && $req_host === $site_host && strpos($req_email, 'noreply@') !== 0)
            ? $req_email
            : $fallback_from_email;

        $headers = array(
            'Content-Type: text/html; charset=UTF-8',
            'From: Sunseekers Tours <' . $sender_email . '>',
        );
        if (!empty($params['replyTo'])) {
            $reply = sanitize_email((string) $params['replyTo']);
            if ($reply && is_email($reply)) {
                $headers[] = 'Reply-To: ' . $reply;
            }
        }

        $last_wp_error = null;
        $on_fail = function($wp_error) use (&$last_wp_error) {
            if (is_wp_error($wp_error)) {
                $last_wp_error = $wp_error->get_error_message();
            }
        };

        $on_phpmailer = function($phpmailer) use ($text, $sender_email) {
            if (empty($phpmailer->AltBody) && !empty($text)) {
                $phpmailer->AltBody = $text;
            }
            // Align envelope Sender (-f Return-Path) & From when using default PHP mail() so Gmail SPF/DMARC passes
            if (isset($phpmailer->Mailer) && $phpmailer->Mailer === 'mail') {
                if (empty($phpmailer->From) || strpos($phpmailer->From, 'wordpress@') === 0) {
                    $phpmailer->From     = $sender_email;
                    $phpmailer->FromName = 'Sunseekers Tours';
                }
                if (empty($phpmailer->Sender)) {
                    $phpmailer->Sender = $phpmailer->From;
                }
            }
        };

        add_action('wp_mail_failed', $on_fail);
        add_action('phpmailer_init', $on_phpmailer, 999);
        $sent = wp_mail($recipients, $subject, $body, $headers);
        remove_action('phpmailer_init', $on_phpmailer, 999);
        remove_action('wp_mail_failed', $on_fail);

        $detail = $sent
            ? 'Sent via wp_mail() as ' . $sender_email
            : ($last_wp_error ? $last_wp_error : 'wp_mail() returned false');

        if ($sent) {
            delete_option('sst_crm_last_mail_error');
        } else {
            update_option('sst_crm_last_mail_error', $detail, false);
        }

        $this->append_log(array(
            'form_name' => 'WP Mail Relay (' . $subject . ')',
            'email'     => implode(', ', $recipients),
            'phone'     => '',
        ), $sent ? 200 : 500, $detail);

        if (!$sent) {
            return new WP_Error(
                'sst_wp_mail_failed',
                'WordPress wp_mail() failed: ' . $detail,
                array('status' => 500, 'detail' => $detail)
            );
        }

        $resp = rest_ensure_response(array(
            'success'    => true,
            'transport'  => 'wp_mail',
            'from'       => $sender_email,
            'recipients' => $recipients,
        ));
        $resp->header('Cache-Control', 'no-store, no-cache, must-revalidate');
        return $resp;
    }

    /**
     * Admin Menu & Settings Page
     */
    public function register_admin_menu() {
        add_options_page(
            'Sunseekers CRM Bridge',
            'Sunseekers CRM',
            'manage_options',
            'sunseekers-crm-bridge',
            array($this, 'render_settings_page')
        );
    }

    public function register_settings() {
        register_setting('sst_crm_bridge_group', self::OPTION_ENABLED);
        register_setting('sst_crm_bridge_group', self::OPTION_ENDPOINT, array('sanitize_callback' => 'esc_url_raw'));
        register_setting('sst_crm_bridge_group', self::OPTION_SECRET, array('sanitize_callback' => 'sanitize_text_field'));
        register_setting('sst_crm_bridge_group', self::OPTION_JS_FALLBACK);
        register_setting('sst_crm_bridge_group', self::OPTION_SITE_MODE, array('sanitize_callback' => array($this, 'sanitize_site_mode')));
        register_setting('sst_crm_bridge_group', self::OPTION_SITE_ORIGIN, array('sanitize_callback' => 'esc_url_raw'));
        register_setting('sst_crm_bridge_group', self::OPTION_SITE_PATHS, array('sanitize_callback' => 'sanitize_text_field'));
    }

    public function sanitize_site_mode($val) {
        return in_array($val, array('off', 'selective', 'full'), true) ? $val : 'off';
    }

    public function handle_test_submission() {
        if (!current_user_can('manage_options')) {
            wp_die('Unauthorized');
        }
        check_admin_referer('sst_crm_test_action');

        $res = $this->send_to_crm(array(
            '_is_test'  => true,
            'form_name' => 'WordPress Bridge Connection Test',
            'fullName'  => 'Sunseekers WP Bridge Test',
            'email'     => 'wp-bridge-test@sunseekerstours.com',
            'phone'     => '+233244311267',
            'tour'      => 'WordPress Direct Connection Verification',
            'message'   => 'Test lead sent directly from WordPress Admin via Sunseekers CRM Bridge plugin.',
            'tags'      => array('BRIDGE_TEST'),
        ), true);

        $status = is_wp_error($res) ? 'error' : ((int) wp_remote_retrieve_response_code($res) < 300 ? 'ok' : 'error');
        wp_safe_redirect(add_query_arg('sst_test', $status, admin_url('options-general.php?page=sunseekers-crm-bridge')));
        exit;
    }

    public function render_settings_page() {
        if (!current_user_can('manage_options')) {
            return;
        }
        $endpoint    = $this->get_endpoint();
        $secret      = $this->get_secret();
        $enabled     = $this->is_enabled();
        $js_fb       = $this->is_js_fallback_enabled();
        $site_mode   = $this->get_site_mode();
        $site_origin = $this->get_site_origin();
        $site_paths  = (string) get_option(self::OPTION_SITE_PATHS, self::DEFAULT_SITE_PATHS);
        $logs        = get_option(self::OPTION_LOGS, array());
        ?>
        <div class="wrap">
            <h1>Sunseekers CRM Direct Bridge</h1>
            <p>Forwards customer enquiries &amp; tour bookings from <strong>sunseekerstours.com</strong> directly into <strong>Sunseekers CRM</strong> in real time (works alongside Jetpack CRM or standalone after Jetpack CRM is removed).</p>

            <?php if (isset($_GET['sst_test']) && $_GET['sst_test'] === 'ok') : ?>
                <div class="notice notice-success is-dismissible"><p><strong>Success!</strong> Test lead was received by Sunseekers CRM. Check your CRM Leads pipeline &amp; Telegram alerts.</p></div>
            <?php elseif (isset($_GET['sst_test'])) : ?>
                <div class="notice notice-error is-dismissible"><p><strong>Connection failed.</strong> Check the Recent Delivery Log below for details.</p></div>
            <?php endif; ?>

            <form method="post" action="options.php" style="background:#fff;padding:20px;border:1px solid #ccd0d4;border-radius:8px;max-width:780px;margin-top:16px;">
                <?php settings_fields('sst_crm_bridge_group'); ?>
                <table class="form-table" role="presentation">
                    <tr>
                        <th scope="row">Enable Direct CRM Sync</th>
                        <td>
                            <input type="hidden" name="<?php echo esc_attr(self::OPTION_ENABLED); ?>" value="0" />
                            <label>
                                <input type="checkbox" name="<?php echo esc_attr(self::OPTION_ENABLED); ?>" value="1" <?php checked($enabled); ?> />
                                Automatically send all WordPress form &amp; tour enquiries to Sunseekers CRM
                            </label>
                        </td>
                    </tr>
                    <tr>
                        <th scope="row">CRM Webhook Endpoint</th>
                        <td>
                            <input type="url" class="large-text" name="<?php echo esc_attr(self::OPTION_ENDPOINT); ?>" value="<?php echo esc_attr($endpoint); ?>" required />
                        </td>
                    </tr>
                    <tr>
                        <th scope="row">Webhook Shared Secret</th>
                        <td>
                            <input type="password" class="regular-text" name="<?php echo esc_attr(self::OPTION_SECRET); ?>" value="<?php echo esc_attr($secret); ?>" required />
                            <p class="description"><?php echo $secret ? '✅ Pre-configured and ready.' : '⚠️ Enter the JETPACK_CRM_WEBHOOK_SECRET from your Sunseekers CRM server.'; ?></p>
                        </td>
                    </tr>
                    <tr>
                        <th scope="row">Universal Form Fallback</th>
                        <td>
                            <input type="hidden" name="<?php echo esc_attr(self::OPTION_JS_FALLBACK); ?>" value="0" />
                            <label>
                                <input type="checkbox" name="<?php echo esc_attr(self::OPTION_JS_FALLBACK); ?>" value="1" <?php checked($js_fb); ?> />
                                Also capture ElementsKit, Jetpack Blocks &amp; custom HTML forms (deduplicated automatically)
                            </label>
                        </td>
                    </tr>
                </table>

                <hr style="margin:22px 0;" />
                <h2 style="margin-top:0;">Website Takeover &amp; WP Travel Engine Replacement (v2.0)</h2>
                <p class="description" style="margin-bottom:12px;">
                    Serve your live Sunseekers Next.js website directly on <strong>sunseekerstours.com</strong> without DNS changes. Whenever you deploy updates to your VPS, this site updates automatically.
                    <code>/wp-admin</code>, WordPress email (<code>wp_mail</code>), and your company email remain untouched.
                    Emergency fallback: append <code>?sst_wp_bypass=1</code> to any URL to view the original WordPress page.
                </p>
                <table class="form-table" role="presentation">
                    <tr>
                        <th scope="row">Website Proxy Mode</th>
                        <td>
                            <select name="<?php echo esc_attr(self::OPTION_SITE_MODE); ?>">
                                <option value="off" <?php selected($site_mode, 'off'); ?>>Off (WordPress renders all pages — CRM Bridge only)</option>
                                <option value="selective" <?php selected($site_mode, 'selective'); ?>>Selective Pages Only (e.g. /calendar-2027, /campaign)</option>
                                <option value="full" <?php selected($site_mode, 'full'); ?>>Full Website Override (Replace WP Travel Engine &amp; Front-End)</option>
                            </select>
                            <p class="description">Recommended rollout: test <strong>Selective Pages Only</strong> first, then switch to <strong>Full Website Override</strong> when ready to deactivate WP Travel Engine.</p>
                        </td>
                    </tr>
                    <tr>
                        <th scope="row">Next.js Site Origin</th>
                        <td>
                            <input type="url" class="large-text" name="<?php echo esc_attr(self::OPTION_SITE_ORIGIN); ?>" value="<?php echo esc_attr($site_origin); ?>" />
                            <p class="description">Live upstream URL of your Sunseekers Next.js site (default: <code><?php echo esc_html(self::DEFAULT_SITE_ORIGIN); ?></code>).</p>
                        </td>
                    </tr>
                    <tr>
                        <th scope="row">Selective Paths</th>
                        <td>
                            <input type="text" class="large-text" name="<?php echo esc_attr(self::OPTION_SITE_PATHS); ?>" value="<?php echo esc_attr($site_paths); ?>" />
                            <p class="description">Comma-separated path prefixes to proxy in <em>Selective Pages Only</em> mode (e.g. <code>/calendar-2027, /campaign</code>).</p>
                        </td>
                    </tr>
                </table>
                <?php submit_button('Save Settings'); ?>
            </form>

            <form method="post" action="<?php echo esc_url(admin_url('admin-post.php')); ?>" style="margin-top:16px;">
                <?php wp_nonce_field('sst_crm_test_action'); ?>
                <input type="hidden" name="action" value="sst_crm_send_test" />
                <?php submit_button('Send Test Lead to Sunseekers CRM →', 'secondary', 'submit', false); ?>
            </form>

            <h2 style="margin-top:28px;">Recent Delivery Log (Last 15 Submissions)</h2>
            <table class="widefat striped" style="max-width:960px;">
                <thead>
                    <tr>
                        <th>Time</th>
                        <th>Form / Source</th>
                        <th>Email</th>
                        <th>Phone</th>
                        <th>Status</th>
                        <th>Response</th>
                    </tr>
                </thead>
                <tbody>
                    <?php if (empty($logs)) : ?>
                        <tr><td colspan="6">No submissions logged yet. Click <strong>Send Test Lead to Sunseekers CRM</strong> above to verify!</td></tr>
                    <?php else : ?>
                        <?php foreach ($logs as $row) : ?>
                            <tr>
                                <td><?php echo esc_html($row['time']); ?></td>
                                <td><?php echo esc_html($row['form']); ?></td>
                                <td><?php echo esc_html($row['email']); ?></td>
                                <td><?php echo esc_html($row['phone']); ?></td>
                                <td><strong><?php echo esc_html($row['status']); ?></strong></td>
                                <td><code><?php echo esc_html($row['detail']); ?></code></td>
                            </tr>
                        <?php endforeach; ?>
                    <?php endif; ?>
                </tbody>
            </table>
        </div>
        <?php
    }

    /**
     * Reverse-Proxy Next.js static assets (/_next/*, /calendar-2027/*.jpg, etc.)
     */
    public function maybe_proxy_nextjs_assets() {
        $mode = $this->get_site_mode();
        if ($mode === 'off') {
            return;
        }
        $req_uri = isset($_SERVER['REQUEST_URI']) ? (string) wp_unslash($_SERVER['REQUEST_URI']) : '/';
        $path    = (string) parse_url($req_uri, PHP_URL_PATH);

        $is_asset = (
            strpos($path, '/_next/') === 0 ||
            strpos($path, '/calendar-2027/') === 0 && preg_match('/\.(jpg|jpeg|png|webp|svg|css|js)$/i', $path)
        );
        if (!$is_asset) {
            return;
        }

        $this->proxy_upstream_request($req_uri, false);
    }

    /**
     * Reverse-Proxy public pages when Selective or Full Website Override is active
     */
    public function maybe_proxy_public_page() {
        $mode = $this->get_site_mode();
        if ($mode === 'off') {
            return;
        }
        if (is_admin() || (defined('DOING_AJAX') && DOING_AJAX) || (defined('DOING_CRON') && DOING_CRON) || (defined('REST_REQUEST') && REST_REQUEST)) {
            return;
        }
        if (isset($_GET['sst_wp_bypass']) && $_GET['sst_wp_bypass'] === '1') {
            return;
        }

        $req_uri = isset($_SERVER['REQUEST_URI']) ? (string) wp_unslash($_SERVER['REQUEST_URI']) : '/';
        $path    = (string) parse_url($req_uri, PHP_URL_PATH);
        if ($path === '') {
            $path = '/';
        }

        // Never intercept WordPress core / admin / login / REST / feed / sitemap endpoints
        $wp_reserved = array('/wp-admin', '/wp-login.php', '/wp-json', '/wp-content', '/wp-includes', '/xmlrpc.php', '/wp-cron.php');
        foreach ($wp_reserved as $prefix) {
            if (stripos($path, $prefix) === 0) {
                return;
            }
        }

        if ($mode === 'selective') {
            $matched = false;
            foreach ($this->get_site_paths() as $prefix) {
                if ($path === $prefix || strpos($path, rtrim($prefix, '/') . '/') === 0) {
                    $matched = true;
                    break;
                }
            }
            if (!$matched) {
                return;
            }
        }

        $this->proxy_upstream_request($req_uri, true);
    }

    /**
     * Fetch upstream Next.js response and stream it cleanly to the browser
     */
    private function proxy_upstream_request($req_uri, $rewrite_html = true) {
        $origin      = $this->get_site_origin();
        $target_url  = $origin . $req_uri;
        $method      = isset($_SERVER['REQUEST_METHOD']) ? strtoupper((string) $_SERVER['REQUEST_METHOD']) : 'GET';
        $public_host = isset($_SERVER['HTTP_HOST']) ? (string) wp_unslash($_SERVER['HTTP_HOST']) : 'sunseekerstours.com';

        $args = array(
            'method'      => $method,
            'timeout'     => 25,
            'redirection' => 0,
            'headers'     => array(
                'X-Forwarded-Host'  => $public_host,
                'X-Forwarded-Proto' => is_ssl() ? 'https' : 'http',
                'User-Agent'        => isset($_SERVER['HTTP_USER_AGENT']) ? (string) wp_unslash($_SERVER['HTTP_USER_AGENT']) : 'Sunseekers-WP-Bridge/2.0',
            ),
        );

        if ($method === 'POST') {
            $raw_body = file_get_contents('php://input');
            if ($raw_body !== false && $raw_body !== '') {
                $args['body'] = $raw_body;
            }
            if (!empty($_SERVER['CONTENT_TYPE'])) {
                $args['headers']['Content-Type'] = (string) wp_unslash($_SERVER['CONTENT_TYPE']);
            }
        }

        $res = wp_remote_request($target_url, $args);
        if (is_wp_error($res)) {
            return; // Fall back to WordPress on upstream error so site never goes down
        }

        $status = (int) wp_remote_retrieve_response_code($res);
        if ($status >= 300 && $status < 400) {
            $location = wp_remote_retrieve_header($res, 'location');
            if (!empty($location)) {
                $location = str_replace($origin, untrailingslashit(home_url()), $location);
                wp_redirect($location, $status);
                exit;
            }
        }

        if ($status >= 500) {
            return; // Fall back to WordPress on upstream 5xx
        }

        status_header($status);
        $content_type  = (string) wp_remote_retrieve_header($res, 'content-type');
        $cache_control = (string) wp_remote_retrieve_header($res, 'cache-control');
        if ($content_type !== '') {
            header('Content-Type: ' . $content_type);
        }
        if ($cache_control !== '') {
            header('Cache-Control: ' . $cache_control);
        }
        header('X-Sunseekers-Proxy: bridge-v2');

        $body = wp_remote_retrieve_body($res);
        if ($rewrite_html && stripos($content_type, 'text/html') !== false) {
            $home = untrailingslashit(home_url());
            $body = str_replace($origin, $home, $body);

            $canonical_url = esc_url($home . (string) parse_url($req_uri, PHP_URL_PATH));
            if (preg_match('/<link[^>]+rel=["\']canonical["\']/i', $body)) {
                $body = preg_replace(
                    '/<link[^>]+rel=["\']canonical["\'][^>]*>/i',
                    '<link rel="canonical" href="' . $canonical_url . '" />',
                    $body,
                    1
                );
            } else {
                $body = str_ireplace('</head>', '<link rel="canonical" href="' . $canonical_url . "\" />\n</head>", $body);
            }
        }

        echo $body;
        exit;
    }
}

new Sunseekers_CRM_Bridge();

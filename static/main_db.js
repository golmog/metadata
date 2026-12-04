// static/main_db.js

var current_data = null;
var current_person_data = [];
var itemImageDisplayVersions = Object.create(null);
var transfer_timer = null;
var current_search_xhr = null;
var is_initial_search_done = false;

var current_edit_actors = [];
var modal_preview_images = [];
var modal_preview_idx = 0;
var p_modal_preview_images = [];
var p_modal_preview_idx = 0;
var cropperInstance = null;
var custom_upload_payload = null;
var modal_pl_url = '';
var modal_p_url = '';
var active_source_type = 'pl';
var current_crop_target_type = 'meta';

var isVideoAudioRestoring = false;
var modalDropdownHoverTimer = null;

// 모달 내부 드래그/크롭 조작 중 바깥 영역에서 마우스를 놓았을 때 의도치 않게 모달이 닫히는 현상 방지
var isModalDragActive = false;
$(document).on('mousedown', '.modal-dialog, .cropper-container', function() {
    isModalDragActive = true;
});
$(document).on('mouseup', function() {
    setTimeout(function() { isModalDragActive = false; }, 80);
});
$(document).on('click', '.modal', function(e) {
    if (this.id !== 'imageCropModal' && e.target === this && isModalDragActive) {
        e.stopImmediatePropagation();
        e.preventDefault();
        return false;
    }
});

// Cropper 내부 시작 동작만 backdrop click보다 앞선 캡처 단계에서 보호한다.
(function imageCropBackdropGuard() {
    if (window.imageCropBackdropGuardInstalled) return;
    window.imageCropBackdropGuardInstalled = true;
    var startedInside = false;
    function reset() { startedInside = false; }
    document.addEventListener(window.PointerEvent ? 'pointerdown' : 'mousedown', function(e) {
        var modal = document.getElementById('imageCropModal');
        var dialog = modal && modal.querySelector('.modal-dialog');
        startedInside = !!(modal && modal.classList.contains('show') && dialog && dialog.contains(e.target));
    }, true);
    document.addEventListener('click', function(e) {
        var inside = startedInside;
        reset();
        var modal = document.getElementById('imageCropModal');
        if (inside && e.detail > 0 && e.isTrusted !== false && modal &&
                modal.classList.contains('show') && e.target === modal) {
            e.preventDefault();
            e.stopImmediatePropagation();
        }
    }, true);
    document.addEventListener('pointercancel', reset, true);
    window.addEventListener('blur', reset);
    $(document).on('show.bs.modal hidden.bs.modal', '#imageCropModal', reset);
})();

// 유저가 설정한 이미지 서버 주소와 비교하여 순수 로컬 미디어 여부 판정
function isLocalServerMediaUrl(url) {
    if (!url || typeof url !== 'string') return false;
    var clean = url.trim();
    if (!clean) return false;

    if (clean.indexOf('/metadata/normal/') !== -1) {
        return false;
    }

    if (clean.indexOf('/') === 0) {
        return true;
    }

    var serverUrl = (typeof window.image_server_url !== 'undefined' && window.image_server_url)
        ? window.image_server_url.trim().replace(/\/+$/, '')
        : '';
    var ddns = (typeof window.meta_db_ddns !== 'undefined' && window.meta_db_ddns)
        ? window.meta_db_ddns.trim().replace(/\/+$/, '')
        : '';

    if (serverUrl && clean.indexOf(serverUrl) === 0) {
        return true;
    }
    if (ddns && clean.indexOf(ddns) === 0) {
        return true;
    }

    return false;
}

// 프록시 URL 여부와 무관하게 순수 원본 URL을 추출하는 정규화 헬퍼
function getCleanSourceUrl(url) {
    if (!url || typeof url !== 'string') return '';
    var clean = url.trim();
    while ((clean.indexOf('/metadata/normal/jav_image') !== -1 || clean.indexOf('/metadata/normal/jav_image_un') !== -1) && clean.indexOf('url=') !== -1) {
        try {
            var match = clean.match(/[?&]url=([^&]+)/);
            if (match && match[1]) {
                clean = decodeURIComponent(match[1]).trim();
            } else {
                break;
            }
        } catch (e) {
            break;
        }
    }
    return clean;
}

// 브라우저 화면 표시(UI 렌더링) 시 필요한 경우에만 FF 프록시 주소로 감싸는 헬퍼
function getDisplayMediaUrl(url, site, mediaType, category) {
    if (!url || typeof url !== 'string') return '';
    var clean = url.trim();
    if (!clean) return '';

    if (isLocalServerMediaUrl(clean)) {
        return clean;
    }
    if (clean.indexOf('/metadata/normal/') !== -1) {
        var existingProxyHost = (typeof window.meta_db_ddns === 'string') ? window.meta_db_ddns.replace(/\/+$/, '') : '';
        if (existingProxyHost && clean.charAt(0) === '/') return existingProxyHost + clean;
        return clean;
    }

    if (clean.indexOf('drive.google.com') !== -1 || clean.indexOf('googleusercontent.com') !== -1) {
        return clean;
    }

    var isProxyActive = (typeof window.meta_db_use_ff_proxy !== 'undefined')
        ? window.meta_db_use_ff_proxy
        : false;

    if (isProxyActive && (clean.indexOf('http://') === 0 || clean.indexOf('https://') === 0)) {
        var isUncen = category ? category === 'JAV_UNCEN' : window.location.pathname.indexOf('jav_uncensored') !== -1;
        var routePath = (mediaType === 'video') ? (isUncen ? 'jav_video_un' : 'jav_video') : (isUncen ? 'jav_image_un' : 'jav_image');
        var siteParam = site ? encodeURIComponent(site) : '';
        var proxyUrl = '/' + package_name + '/normal/' + routePath + '?site=' + siteParam + '&url=' + encodeURIComponent(clean);
        var ddnsHost = (typeof window.meta_db_ddns === 'string') ? window.meta_db_ddns.replace(/\/+$/, '') : '';
        return ddnsHost ? ddnsHost + proxyUrl : proxyUrl;
    }

    return clean;
}

// 크롭 에디터 로드 헬퍼 (중첩 프록시를 완전히 벗겨낸 후 순수 원본 URL에 대해 프록시 생성)
function getSameOriginProxyUrl(url, site, category) {
    if (!url) return '';
    var rawUrl = getCleanSourceUrl(String(url));
    try {
        var host = new URL(rawUrl, window.location.href).hostname.toLowerCase();
        if (host === 'drive.google.com' || /(^|\.)googleusercontent\.com$/.test(host)) return rawUrl;
    } catch (e) { return ''; }
    if (isLocalServerMediaUrl(rawUrl)) {
        return rawUrl;
    }
    if (rawUrl.indexOf('http://') === 0 || rawUrl.indexOf('https://') === 0) {
        var isUncen = category ? category === 'JAV_UNCEN' : window.location.pathname.indexOf('jav_uncensored') !== -1;
        var routePath = isUncen ? 'jav_image_un' : 'jav_image';
        var siteParam = site ? ('&site=' + encodeURIComponent(site)) : '';
        return '/' + package_name + '/normal/' + routePath + '?url=' + encodeURIComponent(rawUrl) + siteParam + '&mode=';
    }
    return rawUrl;
}

// FlaskFarm AJAX 명령 단일 라우팅 제어 함수
var metadataSendCommand = window.globalSendCommand = function(command, arg1, arg2, arg3, callback, options, ajaxGlobal) {
    var pathname = window.location.pathname;
    var current_module_name = (typeof sub !== 'undefined' && sub) ? sub : get_current_module_sub();
    var is_person_page = get_list_context().type === 'person';

    var is_meta_db_system_cmd = (pathname.indexOf('/meta_db/') !== -1) ||
        (typeof command === 'string' && (
            command.indexOf('db_') === 0 ||
            command.indexOf('preview_clip') !== -1 ||
            command === 'get_meta_by_code' ||
            command === 'crop_save' || command === 'crop_direct_save'
        ));

    var target_module = current_module_name;
    if (pathname.indexOf('/meta_db/') !== -1 || is_meta_db_system_cmd) {
        target_module = 'meta_db';
    }

    var is_person_req = command !== 'get_meta_by_code' && (is_person_page ||
        (typeof command === 'string' && command.indexOf('person_') === 0) || (options && options.category === 'PERSON'));

    // Browser requests use FF's login-protected AJAX routes.
    // person_api/meta_api are reserved for FF API-key clients.
    var is_list_command = command === 'web_list' || command === 'list' || command === 'person_web_list';
    var request_url = (is_person_req || is_meta_db_system_cmd)
        ? ('/' + package_name + '/ajax/meta_db/' + (is_list_command ? 'list' : 'command'))
        : ('/' + package_name + '/ajax/' + target_module);

    var postData = {
        sub: target_module,
        command: command || '',
        arg1: (arg1 !== undefined && arg1 !== null) ? arg1 : '',
        arg2: (arg2 !== undefined && arg2 !== null) ? arg2 : '',
        arg3: (arg3 !== undefined && arg3 !== null) ? arg3 : ''
    };
    postData.list_type = is_person_req ? 'person' : 'meta';
    if (options) $.extend(postData, options);
    var callbackSent = false;
    function deliver(data) {
        if (callbackSent) return;
        callbackSent = true;
        if (callback) callback(data);
    }

    return $.ajax({
        url: request_url,
        type: "POST",
        global: ajaxGlobal !== false,
        timeout: command === 'get_meta_by_code' && ajaxGlobal === false ? 60000 : undefined,
        cache: false,
        data: postData,
        dataType: "json",
        success: deliver,
        error: function (request, status, error) {
            var data = request.responseJSON;
            if (!data && request.responseText) {
                try { data = JSON.parse(request.responseText); } catch (e) { /* Transport failure below. */ }
            }
            if (data && typeof data === 'object') {
                deliver(data);
                return;
            }
            if (command !== 'get_meta_by_code') console.warn('[AJAX Error]:', command, status, error);
            var previewOnly = command === 'db_delete_preview' || command === 'db_clear_preview';
            deliver({ret:'error', error_code:'request_outcome_unknown', error_origin:'unknown',
                new_url:'', data:{}, uncertain:!previewOnly,
                msg:previewOnly ? '관련 파일 목록을 불러오지 못했습니다.' : '응답을 확인하지 못했습니다. 다시 실행하지 말고 상세 상태를 새로 조회하세요.'});
        }
    });
};

// 현재 활성화된 모듈 서브명 판별 헬퍼
function get_current_module_sub() {
    var pathname = window.location.pathname;
    if (pathname.indexOf('jav_censored') !== -1) return 'jav_censored';
    if (pathname.indexOf('jav_uncensored') !== -1) return 'jav_uncensored';
    if (pathname.indexOf('western') !== -1) return 'western';
    if (pathname.indexOf('meta_db') !== -1) return 'meta_db';
    return typeof sub !== 'undefined' ? sub : 'jav_censored';
}

function get_list_context() {
    var $list = $('#list_div');
    var current_sub = get_current_module_sub();
    var list_type = $list.attr('data-list-type');
    var is_person_page = list_type === 'person' ||
        (list_type !== 'meta' && ($('#search_domain').length > 0 || window.location.pathname.indexOf('person_list') !== -1));

    var sub_to_cat = {
        'jav_censored': 'JAV_CEN',
        'jav_uncensored': 'JAV_UNCEN',
        'western': 'WESTERN'
    };

    var resolved_category = 'JAV_CEN';
    if (is_person_page) {
        resolved_category = 'PERSON';
    } else if ($('#search_category').length > 0 && $('#search_category').val()) {
        resolved_category = $('#search_category').val();
    } else if (current_sub && sub_to_cat[current_sub]) {
        resolved_category = sub_to_cat[current_sub];
    } else {
        resolved_category = $list.attr('data-list-category') || 'JAV_CEN';
    }

    return {
        type: is_person_page ? 'person' : 'meta',
        category: resolved_category,
        domain: $list.attr('data-list-domain') || (current_sub === 'western' ? 'WESTERN' : 'JAV')
    };
}

function get_storage_prefix() {
    var current_sub = get_current_module_sub();
    return get_list_context().type === 'person'
        ? ('person_' + current_sub + '_')
        : (current_sub + '_dblist_');
}

function updateSiteOptionsByCategory(cat, preserveSiteVal) {
    var $siteSelect = $('#search_site');
    if ($siteSelect.length === 0 || $('#search_category').length === 0) return;

    var siteMapByCat = {
        'JAV_CEN': [
            { val: 'all', text: '전체 사이트' },
            { val: 'dmm', text: 'DMM' },
            { val: 'mgstage', text: 'MGStage' },
            { val: 'jav321', text: 'Jav321' },
            { val: 'javbus', text: 'Javbus' },
            { val: 'javdb', text: 'JavDB' }
        ],
        'JAV_UNCEN': [
            { val: 'all', text: '전체 사이트' },
            { val: '1pondo', text: '1Pondo' },
            { val: '10musume', text: '10Musume' },
            { val: 'carib', text: 'Caribbean' },
            { val: 'heyzo', text: 'Heyzo' },
            { val: 'paco', text: 'Pacopacomama' },
            { val: 'fc2com_official', text: 'FC2 (fc2.com)' },
            { val: 'fc2com_javten', text: 'FC2 (javten)' }
        ],
        'WESTERN': [
            { val: 'all', text: '전체 사이트' },
            { val: 'stashdb', text: 'StashDB' },
            { val: 'tpdb', text: 'ThePornDB' }
        ],
        'AV_ALL': [
            { val: 'all', text: '전체 사이트' },
            { val: 'dmm', text: 'DMM' },
            { val: 'mgstage', text: 'MGStage' },
            { val: 'jav321', text: 'Jav321' },
            { val: 'javbus', text: 'Javbus' },
            { val: 'javdb', text: 'JavDB' },
            { val: '1pondo', text: '1Pondo' },
            { val: '10musume', text: '10Musume' },
            { val: 'carib', text: 'Caribbean' },
            { val: 'heyzo', text: 'Heyzo' },
            { val: 'paco', text: 'Pacopacomama' },
            { val: 'fc2com_official', text: 'FC2 (fc2.com)' },
            { val: 'fc2com_javten', text: 'FC2 (javten)' },
            { val: 'stashdb', text: 'StashDB' },
            { val: 'tpdb', text: 'ThePornDB' }
        ]
    };

    var targetCat = (cat || 'AV_ALL').toUpperCase();
    var optionsList = siteMapByCat[targetCat] || siteMapByCat['AV_ALL'];
    var currentVal = preserveSiteVal || $siteSelect.val() || 'all';

    var html = '';
    var isValidVal = false;
    for (var i = 0; i < optionsList.length; i++) {
        var opt = optionsList[i];
        var isSelected = (opt.val === currentVal);
        if (isSelected) isValidVal = true;
        html += '<option value="' + opt.val + '"' + (isSelected ? ' selected' : '') + '>' + opt.text + '</option>';
    }

    $siteSelect.html(html);
    if (!isValidVal) {
        $siteSelect.val('all');
    }
}

function triggerInitialSearchOnce() {
    if (is_initial_search_done) return;
    is_initial_search_done = true;

    var current_sub = get_current_module_sub();
    var list_context = get_list_context();
    var is_person_page = list_context.type === 'person';
    var storage_pfx = get_storage_prefix();

    if ($('#search_category').length > 0) {
        var saved_cat = localStorage.getItem(storage_pfx + 'search_category') || 'AV_ALL';
        $("#search_category").val(saved_cat);
        $('#list_div').attr('data-list-category', saved_cat);
    }

    var saved_word = localStorage.getItem(storage_pfx + 'search_word') || '';
    $("#search_word").val(saved_word);
    if ($('#search_field').length > 0) {
        $('#search_field').val(localStorage.getItem(storage_pfx + 'search_field') || 'all');
        if (!$('#search_field').val()) $('#search_field').val('all');
    }

    var saved_size = localStorage.getItem(storage_pfx + 'page_size') || (is_person_page ? '30' : '10');
    $("#page_size").val(saved_size);

    var saved_status = localStorage.getItem(storage_pfx + 'search_status') || 'all';
    $("#search_status").val(saved_status);

    var saved_order = localStorage.getItem(storage_pfx + 'search_order') || 'desc';
    $("#search_order").val(saved_order);

    if (!is_person_page) {
        var saved_site = localStorage.getItem(storage_pfx + 'search_site') || 'all';
        if ($('#search_category').length > 0) {
            updateSiteOptionsByCategory($("#search_category").val(), saved_site);
        } else {
            var $siteSelect = $("#search_site").val(saved_site);
            if (!$siteSelect.val()) $siteSelect.val('all');
        }
    } else {
        var default_dom = 'ALL';
        var saved_domain = localStorage.getItem(storage_pfx + 'search_domain') || default_dom;
        $("#search_domain").val(saved_domain);
    }

    var saved_page = localStorage.getItem(storage_pfx + 'current_page') || '1';
    window.globalRequestSearch(saved_page, false);
}

function render_pagination(paging) {
    var p1 = $('#page1');
    var p2 = $('#page2');
    var totalCount = paging === null ? 0 : paging && paging.total_count;
    var summary = totalCount == null ? '' :
        '<div class="small text-muted mb-2">검색 결과: 총 ' + Number(totalCount).toLocaleString('ko-KR') + '건</div>';
    if (!paging || !paging.total_page || paging.total_page <= 1) {
        p1.html(summary);
        p2.html('');
        return;
    }

    var cur_page = parseInt(paging.current_page || paging.page || 1, 10);
    var str = '<div class="btn-toolbar justify-content-center my-2" role="toolbar">';
    str += '<div class="btn-group btn-group-sm" role="group">';

    if (paging.prev_page && paging.prev_page > 0) {
        str += '<button type="button" class="btn btn-secondary db-page-btn" data-page="1" title="첫 페이지 (1페이지)">1</button>';
        str += '<button type="button" class="btn btn-secondary db-page-btn" data-page="' + paging.prev_page + '" title="이전 10페이지">&lt;</button>';
    }

    for (var i = paging.start_page; i <= paging.end_page; i++) {
        if (i === cur_page) {
            str += '<button type="button" class="btn btn-primary active font-weight-bold db-page-btn" data-page="' + i + '">' + i + '</button>';
        } else {
            str += '<button type="button" class="btn btn-secondary db-page-btn" data-page="' + i + '">' + i + '</button>';
        }
    }

    if (paging.next_page && paging.next_page > 0) {
        str += '<button type="button" class="btn btn-secondary db-page-btn" data-page="' + paging.next_page + '" title="다음 10페이지">&gt;</button>';
        str += '<button type="button" class="btn btn-secondary db-page-btn" data-page="' + paging.total_page + '" title="마지막 페이지 (' + paging.total_page + '페이지)">' + paging.total_page + '</button>';
    }

    str += '</div></div>';
    p1.html(summary + str);
    p2.html(str);
}

// 플랫폼 표준 검색/페이징 단일 함수
window.globalRequestSearch = function(page, preserveScroll) {
    var current_sub = get_current_module_sub();
    var pathname = window.location.pathname;
    var list_context = get_list_context();
    var is_person_page = list_context.type === 'person';
    var storage_pfx = get_storage_prefix();

    var page_val = (page !== undefined && page !== null && page !== '') 
        ? page.toString() 
        : (localStorage.getItem(storage_pfx + 'current_page') || '1');

    var search_word = $("#search_word").val() || '';
    var page_size = $("#page_size").val() || (is_person_page ? '30' : '10');

    localStorage.setItem(storage_pfx + 'search_word', search_word);
    localStorage.setItem(storage_pfx + 'page_size', page_size);
    localStorage.setItem(storage_pfx + 'current_page', page_val);

    if ($('#search_category').length > 0) {
        var search_category = $("#search_category").val() || 'AV_ALL';
        localStorage.setItem(storage_pfx + 'search_category', search_category);
        $('#list_div').attr('data-list-category', search_category);
    }

    var savedScrollTop = (preserveScroll === true) ? window.scrollY : 0;

    var post_options = {
        page: page_val,
        search_word: search_word,
        page_size: page_size
    };

    if (is_person_page) {
        var search_domain = $("#search_domain").val() || (current_sub === 'western' ? 'WESTERN' : 'JAV');
        var search_status = $("#search_status").val() || 'all';
        var search_order = $("#search_order").val() || 'desc';

        localStorage.setItem(storage_pfx + 'search_domain', search_domain);
        localStorage.setItem(storage_pfx + 'search_status', search_status);
        localStorage.setItem(storage_pfx + 'search_order', search_order);

        post_options.search_domain = search_domain;
        post_options.search_status = search_status;
        post_options.search_order = search_order;
        post_options.category = 'PERSON';
    } else {
        var search_site = $("#search_site").val() || 'all';
        var search_field = $("#search_field").val() || 'all';
        var search_status = $("#search_status").val() || 'all';
        var search_order = $("#search_order").val() || 'desc';
        localStorage.setItem(storage_pfx + 'search_site', search_site);
        localStorage.setItem(storage_pfx + 'search_field', search_field);
        localStorage.setItem(storage_pfx + 'search_status', search_status);
        localStorage.setItem(storage_pfx + 'search_order', search_order);

        var target_cat = list_context.category;

        post_options.search_site = search_site;
        post_options.search_field = search_field;
        post_options.search_status = search_status;
        post_options.search_order = search_order;
        post_options.category = target_cat;
    }

    var list_command = 'web_list';
    var target_module = ((pathname.indexOf('/meta_db/') !== -1) || is_person_page || list_context.type === 'meta')
        ? 'meta_db'
        : sub;
    var postData = {
        sub: target_module,
        command: list_command,
        arg1: '',
        arg2: '',
        arg3: '',
        list_type: list_context.type,
        _ts: Date.now().toString()
    };
    $.extend(postData, post_options);

    $('#page1').html('');
    $('#page2').html('');

    var skeletonCount = Math.min(parseInt(page_size, 10) || 10, 10);
    var skeletonHtml = '';
    for (var sk = 0; sk < skeletonCount; sk++) {
        skeletonHtml += '<div class="row align-items-start py-3 px-1 border-bottom border-secondary" style="opacity: 0.7;">';
        skeletonHtml += '  <div class="col-sm-2 pl-2 pr-1 d-flex"><div class="skeleton-box mr-2" style="width: 20px; height: 20px; border-radius: 3px;"></div><div class="skeleton-box flex-grow-1" style="height: 140px;"></div></div>';
        skeletonHtml += '  <div class="col-sm-8 pl-1 pr-2">';
        skeletonHtml += '    <div class="skeleton-box mb-2" style="height: 22px; width: 65%;"></div>';
        skeletonHtml += '    <div class="skeleton-box mb-2" style="height: 16px; width: 35%;"></div>';
        skeletonHtml += '    <div class="skeleton-box mb-1" style="height: 14px; width: 95%;"></div>';
        skeletonHtml += '    <div class="skeleton-box" style="height: 14px; width: 85%;"></div>';
        skeletonHtml += '  </div>';
        skeletonHtml += '  <div class="col-sm-2 pl-1 pr-2"><div class="skeleton-box mb-2" style="height: 28px;"></div><div class="skeleton-box mb-2" style="height: 28px;"></div><div class="skeleton-box" style="height: 28px;"></div></div>';
        skeletonHtml += '</div>';
    }
    $('#list_div').html(skeletonHtml);

    if (current_search_xhr && typeof current_search_xhr.abort === 'function') {
        current_search_xhr.abort();
        current_search_xhr = null;
    }

    var request_url = (is_person_page || list_context.type === 'meta')
        ? ('/' + package_name + '/ajax/meta_db/list')
        : ('/' + package_name + '/ajax/' + target_module);

    current_search_xhr = $.ajax({
        url: request_url,
        type: 'POST',
        cache: false,
        data: postData,
        dataType: 'json',
        success: function(ret){
            current_search_xhr = null;
            if (ret && ret.success) {
                if (typeof ret.meta_db_use_ff_proxy !== 'undefined') {
                    window.meta_db_use_ff_proxy = Boolean(ret.meta_db_use_ff_proxy);
                }
                if (typeof ret.meta_db_ddns !== 'undefined') {
                    window.meta_db_ddns = ret.meta_db_ddns || '';
                }
                if (ret.image_server_url) {
                    window.image_server_url = ret.image_server_url;
                }

                var listData = ret.list || [];
                if (typeof listData === 'string') {
                    try { listData = JSON.parse(listData); } catch (e) { listData = []; }
                }

                try {
                    make_list(listData);
                } catch (renderErr) {
                    $('#list_div').html('<div class="col-12 text-center p-4 text-danger font-weight-bold">렌더링 에러: ' + renderErr.message + '</div>');
                    return;
                }

                render_pagination(ret.paging);

                if (preserveScroll && savedScrollTop > 0) {
                    setTimeout(function() {
                        window.scrollTo({ top: savedScrollTop, behavior: 'instant' });
                    }, 10);
                }
                return;
            }

            var listEl = document.getElementById("list_div");
            if (listEl) {
                listEl.innerHTML = '<div class="col-12 text-center p-4 text-warning">목록을 불러오지 못했습니다.</div>';
            }
            if (typeof notify === 'function') {
                var msg = (ret && (ret.msg || ret.message)) ? (ret.msg || ret.message) : '목록 조회 응답이 올바르지 않습니다.';
                notify(msg, 'warning');
            }
        },
        error: function(request, status, error){
            if (status === 'abort') return;
            current_search_xhr = null;
            var listEl = document.getElementById("list_div");
            if (listEl) {
                listEl.innerHTML = '<div class="col-12 text-center p-4 text-danger">목록 요청 실패: ' + (error || status || '서버 응답 없음') + '</div>';
            }
            if (typeof notify === 'function') {
                notify('목록 요청 실패: ' + (error || status || 'unknown'), 'warning');
            }
        }
    });
};

window.__mainDbGlobalRequestSearch = window.globalRequestSearch;
window.request_search = window.globalRequestSearch;
window.request_db_search = window.globalRequestSearch;
window.request_person_search = window.globalRequestSearch;

// 6개 표준 모달 DOM 동적 주입
function injectDbModals() {
    if ($('#dbEditModal').length === 0) {
        $('body').append(`
        <div class="modal fade" id="dbEditModal" tabindex="-1" role="dialog" aria-hidden="true">
          <div class="modal-dialog modal-xl" role="document">
            <div class="modal-content db-modal-content" style="min-width: 880px; min-height: 580px; max-height: 90vh; display: flex; flex-direction: column; overflow: hidden;">
              <div class="modal-header py-2 bg-dark text-white" style="cursor: move; user-select: none; flex-shrink: 0;">
                <h5 class="modal-title font-weight-bold text-info" id="db_edit_modal_title">메타데이터 편집</h5>
                <button type="button" class="close text-white" data-dismiss="modal" aria-label="Close"><span aria-hidden="true">&times;</span></button>
              </div>
              <div class="modal-body py-3" style="overflow-y: auto; flex: 1 1 auto;">
                <input type="hidden" id="edit_code">
                <input type="hidden" id="edit_idx">
                <div class="row mb-2">
                  <div class="col-md-4 d-flex flex-column p-2 rounded justify-content-between" style="background: #14171a; height: 370px;">
                    <div class="d-flex align-items-center justify-content-center shadow-sm rounded overflow-hidden" style="width: 100%; height: 310px; background: #0a0c0e; position: relative;">
                      <span class="badge shadow-sm font-weight-bold" id="preview_img_type" style="position: absolute; top: 10px; left: 10px; z-index: 5; font-size: 0.78rem; padding: 4px 8px; background: rgba(0, 123, 255, 0.55); color: #ffffff; border: 1px solid rgba(255, 255, 255, 0.3); backdrop-filter: blur(4px);">Poster</span>
                      <div id="preview_modal_spinner" class="spinner-border text-info position-absolute modal-image-spinner" role="status" style="width: 2.2rem; height: 2.2rem; z-index: 4; display: none;">
                        <span class="sr-only">Loading...</span>
                      </div>
                      <img id="preview_modal_img" src="" class="enlarge-img" style="max-width: 100%; max-height: 100%; width: auto; height: auto; object-fit: contain; display: none; cursor: zoom-in;" alt="Preview" title="클릭하여 원본 크게 보기">
                      <div id="preview_no_img" class="text-muted small">No Image</div>
                    </div>
                    <div class="d-flex align-items-center justify-content-between w-100 pt-2 px-1" style="height: 44px;">
                      <button type="button" class="btn btn-sm btn-secondary font-weight-bold px-3 shadow-sm" id="btn_preview_prev" title="이전 이미지">&lt; 이전</button>
                      <span class="small font-weight-bold text-info" id="preview_counter">0 / 0</span>
                      <button type="button" class="btn btn-sm btn-secondary font-weight-bold px-3 shadow-sm" id="btn_preview_next" title="다음 이미지">다음 &gt;</button>
                    </div>
                  </div>

                  <div class="col-md-8 pl-3 pr-2">
                    <div class="form-row mb-2">
                      <div class="col-md-6"><label class="small font-weight-bold mb-1">고유 식별코드 (Code)</label><input type="text" class="form-control form-control-sm bg-light" id="edit_code_view" readonly placeholder="고유 식별코드 없음"></div>
                      <div class="col-md-6"><label class="small font-weight-bold mb-1">표시 품번 (UI Code)</label><input type="text" class="form-control form-control-sm" id="edit_ui_code" placeholder="표시할 품번을 입력하세요"></div>
                    </div>
                    <div class="form-row mb-2">
                      <div class="col-md-6"><label class="small font-weight-bold mb-1">출처 사이트 (Site)</label><input type="text" class="form-control form-control-sm bg-light" id="edit_site" readonly placeholder="출처 사이트 없음"></div>
                      <div class="col-md-6"><label class="small font-weight-bold mb-1">평점 (0.0 ~ 5.0)</label><input type="number" step="0.1" class="form-control form-control-sm" id="edit_rating" placeholder="평점 미등록 (0.0 ~ 5.0)"></div>
                    </div>
                    <div class="form-row mb-2">
                      <div class="col-md-6"><label class="small font-weight-bold mb-1">출시일 (YYYY-MM-DD)</label><input type="text" class="form-control form-control-sm" id="edit_premiered" placeholder="예: 2026-10-16"></div>
                      <div class="col-md-6"><label class="small font-weight-bold mb-1">출시년도 (Year)</label><input type="number" class="form-control form-control-sm" id="edit_year" placeholder="예: 2026"></div>
                    </div>
                    <div class="form-row mb-2">
                      <div class="col-md-6"><label class="small font-weight-bold mb-1">제작사 / 스튜디오</label><input type="text" class="form-control form-control-sm" id="edit_studio" placeholder="제작사 / 스튜디오 이름"></div>
                      <div class="col-md-6"><label class="small font-weight-bold mb-1">시리즈</label><input type="text" class="form-control form-control-sm" id="edit_series" placeholder="시리즈 미등록"></div>
                    </div>
                    <div class="form-row mb-2">
                      <div class="col-md-6"><label class="small font-weight-bold mb-1">감독</label><input type="text" class="form-control form-control-sm" id="edit_director" placeholder="감독 이름"></div>
                      <div class="col-md-6"><label class="small font-weight-bold mb-1">재생시간 (분)</label><input type="number" class="form-control form-control-sm" id="edit_runtime" placeholder="재생시간 (분)"></div>
                    </div>
                    <div class="form-row mb-2">
                      <div class="col-md-12" id="div_edit_genres"><label class="small font-weight-bold mb-1">장르 목록 <span class="text-muted font-weight-normal">(쉼표 구분)</span></label><input type="text" class="form-control form-control-sm" id="edit_genres" placeholder="장르를 쉼표로 구분해 입력하세요"></div>
                      <div class="col-md-6" id="div_edit_mpaa" style="display: none;"><label class="small font-weight-bold mb-1">관람 등급 (MPAA)</label><input type="text" class="form-control form-control-sm" id="edit_mpaa" placeholder="예: 청소년 관람불가"></div>
                    </div>
                  </div>
                </div>

                <div class="form-group mb-2"><label class="small font-weight-bold mb-1">최종 제목 (Title)</label><input type="text" class="form-control form-control-sm" id="edit_title" placeholder="제목을 입력하세요"></div>
                <div class="form-group mb-2"><label class="small font-weight-bold mb-1">원문/번역 부제 (Tagline)</label><input type="text" class="form-control form-control-sm" id="edit_tagline" placeholder="부제 미등록"></div>
                <div class="form-group mb-2"><label class="small font-weight-bold mb-1">줄거리 (Plot)</label><textarea class="form-control form-control-sm" id="edit_plot" rows="3" placeholder="줄거리 미등록"></textarea></div>

                <div class="form-group mb-2 p-2 border rounded bg-light">
                  <div class="d-flex justify-content-between align-items-center mb-1">
                    <label class="small font-weight-bold mb-0 text-dark">출연 배우</label>
                    <button type="button" class="btn btn-sm btn-outline-primary font-weight-bold py-1 px-2" id="btn_open_actor_search_modal">+ 배우 추가</button>
                  </div>
                  <div id="edit_actors_badges" class="d-flex flex-wrap align-items-center"></div>
                </div>

                <div class="form-row mb-2">
                  <div class="col-md-6">
                    <label class="small font-weight-bold mb-1">대표 포스터 URL (Poster)</label>
                    <input type="text" class="form-control form-control-sm" id="edit_poster_url" placeholder="포스터 원본 URL 없음 (https://...)">
                    <input type="text" class="form-control form-control-sm bg-light mt-1" id="edit_poster_relative_path" readonly placeholder="저장된 포스터 상대 경로 없음">
                    <input type="text" class="form-control form-control-sm bg-light mt-1" id="edit_poster_url_final" readonly placeholder="포스터 최종 URL 없음">
                    ${itemImageControls("p")}
                  </div>
                  <div class="col-md-6">
                    <label class="small font-weight-bold mb-1">랜드스케이프 커버 URL (Landscape)</label>
                    <input type="text" class="form-control form-control-sm" id="edit_landscape_url" placeholder="가로 커버 원본 URL 없음 (https://...)">
                    <input type="text" class="form-control form-control-sm bg-light mt-1" id="edit_landscape_relative_path" readonly placeholder="저장된 가로 커버 상대 경로 없음">
                    <input type="text" class="form-control form-control-sm bg-light mt-1" id="edit_landscape_url_final" readonly placeholder="가로 커버 최종 URL 없음">
                    ${itemImageControls("pl")}
                  </div>
                </div>

                <div class="form-group mb-2"><label class="small font-weight-bold mb-1">팬아트 이미지 URLs <span class="text-muted font-weight-normal">(줄바꿈으로 구분)</span></label><textarea class="form-control form-control-sm" id="edit_fanarts" rows="2" placeholder="https://... (엔터로 여러 개)"></textarea></div>

                <!-- 예고편 및 프리뷰 클립 분리 관리 영역 -->
                <div class="form-group mb-2 p-2 border rounded" style="background: rgba(255, 255, 255, 0.02); border-color: #343a40 !important;">
                  <!-- 공식 예고편 영역 -->
                  <div class="d-flex justify-content-between align-items-center mb-1">
                    <label class="small font-weight-bold mb-0 text-white">공식 예고편 (Official Trailer)</label>
                    <span class="badge badge-dark border border-secondary text-info btn-play-trailer-modal" id="btn_modal_play_trailer" style="cursor: pointer; font-size: 0.82rem; padding: 3px 8px; display: none;" title="공식 예고편 재생">🎬 공식 트레일러 재생</span>
                  </div>
                  <input type="text" class="form-control form-control-sm" id="edit_trailer_url" placeholder="공식 예고편 스트림 URL이 없습니다. (수동 입력 가능)">

                  <div class="d-flex justify-content-between align-items-center mt-2 pt-2 border-top border-secondary">
                    <span class="small font-weight-bold text-muted">개인 저장소 <span id="badge_preview_status" class="badge badge-secondary">미저장</span></span>
                    <div>
                      <button type="button" class="btn btn-sm btn-outline-success" id="btn_modal_play_saved_trailer" style="display:none">저장된 트레일러 재생</button>
                      <button type="button" class="btn btn-sm btn-outline-success" id="btn_modal_play_preview" style="display:none">프리뷰 재생</button>
                      <button type="button" class="btn btn-sm btn-outline-primary" id="btn_modal_create_preview">프리뷰 수동 생성</button>
                    </div>
                  </div>
                  <div id="div_saved_trailer_box" class="input-group input-group-sm mt-1" style="display:none">
                    <div class="input-group-prepend"><span class="input-group-text">트레일러</span></div>
                    <input class="form-control bg-light" id="edit_saved_trailer_path" readonly placeholder="트레일러 상대 경로 미기록">
                    <input class="form-control bg-light" id="edit_saved_trailer_url" readonly placeholder="트레일러 FF proxy URL 없음">
                    <div class="input-group-append"><button type="button" class="btn btn-outline-danger btn-delete-stored-video" data-video-type="trailer">삭제</button></div>
                  </div>
                  <div id="div_preview_clip_box" class="input-group input-group-sm mt-1" style="display:none">
                    <div class="input-group-prepend"><span class="input-group-text">프리뷰</span></div>
                    <input class="form-control bg-light" id="edit_preview_path" readonly placeholder="프리뷰 상대 경로 미기록">
                    <input class="form-control bg-light" id="edit_preview_url" readonly placeholder="프리뷰 FF proxy URL 없음">
                    <div class="input-group-append"><button type="button" class="btn btn-outline-danger btn-delete-stored-video" data-video-type="preview">삭제</button></div>
                  </div>
                  <div id="div_preview_source_bar" class="p-2 my-2 rounded bg-dark border border-secondary shadow-sm" style="display: none;">
                    <div class="d-flex align-items-center">
                      <span class="small font-weight-bold text-info mr-2 text-nowrap">🎥 원본 파일:</span>
                      <input type="text" class="form-control form-control-sm mr-2" id="input_preview_source_path" placeholder="/mnt/nas/video/ABC-123.mp4 (전체 절대 경로)">
                      <button type="button" class="btn btn-sm btn-secondary mr-1 text-nowrap font-weight-bold py-1 px-2" id="btn_cancel_preview_source">취소</button>
                      <button type="button" class="btn btn-sm btn-primary text-nowrap font-weight-bold py-1 px-3" id="btn_confirm_create_preview">생성 실행</button>
                    </div>
                  </div>

                </div>

                <div class="form-group mb-2">
                  <label class="small font-weight-bold mb-1">정보 출처 URL</label>
                  <div class="input-group input-group-sm">
                    <input type="text" class="form-control bg-light" id="edit_info_url" readonly placeholder="정보 출처 링크가 없습니다.">
                    <div class="input-group-append">
                      <button class="btn btn-outline-info font-weight-bold" type="button" id="btn_open_meta_info_url" title="새 탭에서 정보 출처 페이지 열기">🔗 열기</button>
                    </div>
                  </div>
                </div>
                <section class="western-fingerprint-section border rounded p-3 mt-3" style="display:none">
                  <h6>사용자 지문 (별도 저장)</h6>
                  <div class="western-fingerprint-list mb-2"></div>
                  <input type="text" class="form-control western-fingerprint-path mb-2" placeholder="FF에서 읽을 수 있는 영상의 절대 경로 (저장하지 않음)">
                  <button type="button" class="btn btn-sm btn-outline-info western-fingerprint-calculate">지문 획득/계산</button>
                  <button type="button" class="btn btn-sm btn-outline-primary western-fingerprint-add" disabled>사용자 지문 추가</button>
                  <div class="western-fingerprint-status mt-2" role="status"></div>
                </section>
              </div>
              <div class="modal-footer py-2 d-flex justify-content-between flex-wrap" style="flex-shrink: 0;">
                <div class="d-flex align-items-center flex-wrap mb-1 mb-md-0">
                  <button type="button" class="btn btn-sm btn-outline-info font-weight-bold mr-2" id="btn_view_db_json">JSON 보기</button>

                  <div class="dropdown mr-2">
                    <button class="btn btn-sm btn-outline-primary custom-dropdown-toggle font-weight-bold py-1" type="button">
                      미디어 관리
                    </button>
                    <div class="dropdown-menu shadow">
                      <a class="dropdown-item btn_modal_crop text-light font-weight-bold" href="#">✏️ 포스터 크롭 에디터</a>
                      <a class="dropdown-item btn_modal_refresh_image_only text-primary font-weight-bold" href="#" title="사이트 검색 없이 개인 저장소와 DB를 대조하고 잘못된 미디어 등록도 보정합니다. 원격 파일 변경 없음" data-media-action="reuse">🔄 이미지/미디어 동기화</a>
                      <a class="dropdown-item btn_modal_refresh_image_only text-warning font-weight-bold" href="#" title="사이트를 재조회해 일반 이미지·공식 영상을 재처리합니다. 사용자 이미지와 기존 프리뷰 보호" data-media-action="replace">🔁 이미지/미디어 재처리</a>
                    </div>
                  </div>

                  <div class="dropdown">
                    <button class="btn btn-sm btn-outline-success custom-dropdown-toggle font-weight-bold py-1" type="button">
                      메타 갱신
                    </button>
                    <div class="dropdown-menu shadow">
                      <a class="dropdown-item btn_modal_refresh_in_place text-light font-weight-bold" href="#">📌 현재 사이트 갱신</a>
                      <a class="dropdown-item btn_modal_refresh_auto_search text-success font-weight-bold" href="#">🔍 전체 사이트 재검색</a>
                    </div>
                  </div>
                </div>

                <div>
                  <span class="small text-warning mr-2" id="db_edit_dirty_hint" style="display:none">미적용 변경사항</span>
                  <button type="button" class="btn btn-secondary" data-dismiss="modal">취소</button>
                  <button type="button" class="btn btn-outline-primary font-weight-bold ml-1" id="btn_apply_db_edit">적용</button>
                  <button type="button" class="btn btn-primary font-weight-bold ml-1" id="btn_save_db_edit">DB에 저장</button>
                </div>
              </div>
            </div>
          </div>
        </div>`);
    }

    if ($('#dbJsonViewModal').length === 0) {
        $('body').append(`
        <div class="modal fade" id="dbJsonViewModal" tabindex="-1" role="dialog" aria-hidden="true">
          <div class="modal-dialog modal-lg" role="document">
            <div class="modal-content border border-secondary shadow-lg" style="min-width: 680px; max-height: 85vh;">
              <div class="modal-header py-2 bg-dark text-white">
                <h6 class="modal-title font-weight-bold text-info" id="db_json_modal_title">메타데이터 JSON 원본 뷰어</h6>
                <button type="button" class="close text-white" data-dismiss="modal" aria-label="Close"><span aria-hidden="true">&times;</span></button>
              </div>
              <div class="modal-body p-2" style="background: #0d1117;">
                <textarea id="db_json_modal_textarea" class="form-control form-control-sm text-light font-monospace" style="background: #0d1117; color: #58a6ff; border: 1px solid #30363d; font-family: monospace; font-size: 0.82rem; height: 60vh; resize: vertical;" readonly></textarea>
              </div>
              <div class="modal-footer py-2 d-flex justify-content-between">
                <button type="button" class="btn btn-sm btn-outline-success font-weight-bold" id="btn_copy_db_json">클립보드 복사</button>
                <button type="button" class="btn btn-sm btn-secondary" data-dismiss="modal">닫기</button>
              </div>
            </div>
          </div>
        </div>`);
    }

    if ($('#videoPreviewModal').length === 0) {
        $('body').append(`
        <div class="modal fade" id="videoPreviewModal" tabindex="-1" role="dialog" aria-hidden="true">
          <div class="modal-dialog modal-dialog-centered" role="document" style="max-width: none; width: auto; margin: auto;">
            <div class="modal-content bg-dark border border-secondary shadow-lg overflow-hidden" style="min-width: 380px; min-height: 260px; max-width: 96vw; max-height: 94vh; width: 920px; height: 560px; resize: both; display: flex; flex-direction: column;">
              <div class="modal-header py-2 bg-dark text-white d-flex justify-content-between align-items-center" style="cursor: move; user-select: none; flex-shrink: 0;">
                <h6 class="modal-title font-weight-bold text-info" id="video_preview_modal_title">예고편 비디오 미리보기</h6>
                <button type="button" class="close text-white" data-dismiss="modal" aria-label="Close"><span aria-hidden="true">&times;</span></button>
              </div>
              <div class="modal-body p-0 d-flex justify-content-center align-items-center flex-grow-1" style="background: #000; overflow: hidden; min-height: 0;">
                <video id="video_preview_player" controls autoplay playsinline style="width: 100%; height: 100%; max-width: 100%; max-height: 100%; object-fit: contain; background: #000; display: block;" src=""></video>
                <div id="video_key_feedback" role="status" aria-live="polite" aria-atomic="true"></div>
              </div>
            </div>
          </div>
        </div>`);
    }

    if ($('#actorSearchModal').length === 0) {
        $('body').append(`
        <div class="modal fade" id="actorSearchModal" tabindex="-1" role="dialog" aria-hidden="true">
          <div class="modal-dialog modal-lg" role="document">
            <div class="modal-content border border-secondary shadow-lg d-flex flex-column" style="min-width: 620px; min-height: 500px; height: 75vh; overflow: hidden;">
              <div class="modal-header py-2 bg-dark text-white" style="cursor: move; user-select: none; flex-shrink: 0;">
                <h6 class="modal-title font-weight-bold text-info">출연 배우 검색 및 추가</h6>
                <button type="button" class="close text-white" data-dismiss="modal" aria-label="Close"><span aria-hidden="true">&times;</span></button>
              </div>
              <div class="modal-body p-3 d-flex flex-column flex-grow-1" style="min-height: 0; overflow-y: auto;">
                <div class="d-flex justify-content-between align-items-center mb-2 flex-wrap">
                  <div class="input-group input-group-sm mr-2 mb-1" style="flex: 1; min-width: 220px;">
                    <input type="text" class="form-control" id="actor_search_kw" placeholder="배우 이름, 일본어/영문 이름, 식별코드(PA106, PS..., PT... 등) 검색">
                    <div class="input-group-append"><button class="btn btn-primary font-weight-bold" id="btn_perform_actor_search">검색</button></div>
                  </div>
                  <div class="d-flex align-items-center mb-1">
                    <div class="custom-control custom-checkbox mr-3">
                      <input type="checkbox" class="custom-control-input" id="actor_search_include_aliases" checked>
                      <label class="custom-control-label font-weight-bold text-muted" for="actor_search_include_aliases" style="cursor: pointer; font-size: 0.92rem;">별칭 포함</label>
                    </div>
                    <select id="actor_search_sort" class="form-control form-control-sm" style="width: 170px;">
                      <option value="match" selected>정확도/일치순</option>
                      <option value="id_asc">코드/ID 번호순 (1-9)</option>
                      <option value="id_desc">코드/ID 번호순 (9-1)</option>
                      <option value="name_asc">이름순 (ㄱ-ㅎ/A-Z)</option>
                      <option value="name_desc">이름 역순 (ㅎ-ㄱ/Z-A)</option>
                    </select>
                  </div>
                </div>
                <div class="table-responsive border rounded flex-grow-1" style="height: 100%; min-height: 220px; overflow-y: auto; background: #1a1d21;">
                  <table class="table table-sm table-hover mb-0 text-white">
                    <thead class="thead-dark small"><tr><th class="text-center" style="width: 80px;">사진</th><th style="width: 180px;">배우 이름</th><th>원문 / 영문 / 별칭</th><th class="text-center" style="width: 90px;">추가</th></tr></thead>
                    <tbody id="actor_search_results_tbody"><tr><td colspan="4" class="text-center text-muted py-4">배우 이름을 입력하여 검색하세요.</td></tr></tbody>
                  </table>
                </div>
              </div>
              <div class="modal-footer py-2" style="flex-shrink: 0;"><button type="button" class="btn btn-sm btn-secondary" data-dismiss="modal">닫기</button></div>
            </div>
          </div>
        </div>`);
    }

    if ($('#imageCropModal').length === 0) {
        $('body').append(`
        <div class="modal fade" id="imageCropModal" tabindex="-1" role="dialog" aria-hidden="true">
          <div class="modal-dialog modal-dialog-centered" role="document" style="max-width: 950px; width: 95%;">
            <div class="modal-content border border-secondary shadow-lg">
              <div class="modal-header d-flex justify-content-between align-items-center py-2 border-bottom border-secondary bg-dark text-white">
                <h5 class="modal-title font-weight-bold text-info" id="crop_modal_title" style="font-size: 1.05em;">크롭 에디터</h5>
                <button type="button" class="close text-white" data-dismiss="modal" aria-label="Close"><span aria-hidden="true">&times;</span></button>
              </div>
              <div class="modal-body p-2">
                <input type="hidden" id="crop_target_code">
                <input type="hidden" id="crop_target_category">
                <input type="hidden" id="crop_person_id">
                <input type="hidden" id="crop_person_domain" value="JAV">
                <input type="hidden" id="crop_has_user_poster">

                <div class="d-flex justify-content-between align-items-center mb-2 px-2 py-1 rounded bg-dark border border-secondary flex-wrap">
                  <div class="d-flex align-items-center flex-nowrap mb-1 mb-md-0">
                    <div class="btn-group btn-group-sm mr-2" role="group" id="crop_meta_sources">
                      <button type="button" class="btn btn-primary font-weight-bold" id="btn_source_pl" title="가로 커버(PL)를 소스로 불러옵니다.">PL</button>
                      <button type="button" class="btn btn-outline-light" id="btn_source_p" title="세로 포스터(P)를 소스로 불러옵니다.">P</button>
                    </div>

                    <div class="btn-group btn-group-sm mr-2" role="group">
                      <button type="button" class="btn btn-info font-weight-bold" id="btn_crop_ratio_lock" title="표준 AV 비율 (1:1.4225)">1.42</button>
                      <button type="button" class="btn btn-outline-light font-weight-bold" id="btn_crop_ratio_portrait" title="3:4 프로필 비율">3:4</button>
                      <button type="button" class="btn btn-outline-light font-weight-bold" id="btn_crop_ratio_square" title="1:1 정사각형 비율">1:1</button>
                      <button type="button" class="btn btn-outline-light font-weight-bold" id="btn_crop_ratio_free" title="자유 비율">자유</button>
                    </div>

                    <div class="btn-group btn-group-sm" role="group">
                      <button type="button" class="btn btn-outline-light" id="btn_crop_rotate_left" title="좌측 90도 회전">좌 90°</button>
                      <button type="button" class="btn btn-outline-light" id="btn_crop_rotate_right" title="우측 90도 회전">우 90°</button>
                      <button type="button" class="btn btn-outline-warning" id="btn_crop_reset">리셋</button>
                    </div>
                  </div>

                  <div class="d-flex align-items-center flex-nowrap">
                    <button type="button" class="btn btn-sm btn-outline-info font-weight-bold py-1 mr-1" id="btn_toggle_crop_url" title="이미지 웹 주소 입력">🔗 URL 로드</button>
                    <button type="button" class="btn btn-sm btn-warning font-weight-bold py-1 mr-1" id="btn_direct_save_user" style="display: none;" title="현재 로드된 이미지를 크롭 없이 직접 저장합니다."><span id="text_direct_save_user">💾 _pl_user 저장</span></button>
                    <label class="btn btn-sm btn-outline-success mb-0 font-weight-bold py-1 mr-1" id="lbl_upload_pl" style="cursor: pointer;" title="가로 커버 업로드"><span>📁 가로(PL)</span><input type="file" id="input_upload_pl" accept="image/*" style="display: none;"></label>
                    <label class="btn btn-sm btn-success mb-0 font-weight-bold py-1" id="lbl_upload_p" style="cursor: pointer;" title="세로 포스터 업로드"><span>🖼️ 세로(P)</span><input type="file" id="input_upload_p" accept="image/*" style="display: none;"></label>
                    <label class="btn btn-sm btn-success mb-0 font-weight-bold py-1" id="lbl_upload_person" style="cursor: pointer; display: none;" title="프로필 사진 업로드"><span>🖼️ 사진 업로드</span><input type="file" id="input_upload_person" accept="image/*" style="display: none;"></label>
                  </div>
                </div>

                <div id="crop_url_bar" class="p-2 mb-2 rounded bg-dark border border-secondary shadow-sm" style="display: none;">
                  <div class="d-flex align-items-center">
                    <span class="small font-weight-bold text-info mr-2 text-nowrap">🔗 URL:</span>
                    <input type="text" class="form-control form-control-sm mr-2" id="input_crop_url" placeholder="https://... 이미지 주소 붙여넣기">
                    <button class="btn btn-sm btn-secondary mr-1 text-nowrap font-weight-bold py-1 px-2" type="button" id="btn_cancel_crop_url">취소</button>
                    <button class="btn btn-sm btn-primary text-nowrap font-weight-bold py-1 px-3" type="button" id="btn_apply_crop_url">로드</button>
                  </div>
                </div>

                <div class="crop-view-wrapper" style="width: 100%; height: 540px; background: #0a0a0a; border-radius: 4px; border: 1px solid #333; overflow: hidden;">
                  <img id="cropper_image" src="" style="display: block; max-width: 100%;" alt="Crop Source">
                </div>
              </div>
              <div class="modal-footer py-2 d-flex justify-content-between border-top border-secondary">
                <span class="text-muted small" id="crop_footer_notice">※ 저장 시 <code>_user.jpg</code> 파일로 생성되어 대표 이미지로 적용됩니다.</span>
                <div>
                  <button type="button" class="btn btn-secondary" data-dismiss="modal">취소</button>
                  <button type="button" class="btn btn-primary font-weight-bold" id="btn_save_crop_result">이미지 저장 (_user)</button>
                </div>
              </div>
            </div>
          </div>
        </div>`);
    }

    if ($('#personEditModal').length === 0) {
        $('body').append(`
        <div class="modal fade" id="personEditModal" tabindex="-1" role="dialog" aria-hidden="true">
          <div class="modal-dialog modal-xl" role="document">
            <div class="modal-content person-modal-content" style="min-width: 880px; min-height: 580px; max-height: 90vh; display: flex; flex-direction: column; overflow: hidden;">
              <div class="modal-header py-2 bg-dark text-white" style="cursor: move; user-select: none; flex-shrink: 0;">
                <h6 class="modal-title font-weight-bold text-info" id="person_modal_title">인물 상세 정보 편집</h6>
                <button type="button" class="close text-white" data-dismiss="modal" aria-label="Close"><span aria-hidden="true">&times;</span></button>
              </div>
              <div class="modal-body py-3" style="overflow-y: auto; flex: 1 1 auto;">
                <input type="hidden" id="p_edit_id">
                <input type="hidden" id="p_edit_thumb">
                <input type="hidden" id="p_edit_selected_primary_url">
                <div class="row mb-2">
                  <div class="col-md-4 d-flex flex-column p-2 rounded justify-content-between" style="background: #14171a; height: 440px;">
                    <div class="d-flex align-items-center justify-content-center shadow-sm rounded overflow-hidden" style="width: 100%; height: 380px; background: #0a0c0e; position: relative;">
                      <span class="badge shadow-sm font-weight-bold" id="p_preview_img_type" style="position: absolute; top: 10px; left: 10px; z-index: 5; font-size: 0.78rem; padding: 4px 8px; background: rgba(0, 0, 0, 0.55); color: #e0e6ed; border: 1px solid rgba(255, 255, 255, 0.15); backdrop-filter: blur(4px);">SERVER</span>
                      <div id="p_modal_spinner" class="spinner-border text-info position-absolute modal-image-spinner" role="status" style="width: 2.2rem; height: 2.2rem; z-index: 4; display: none;">
                        <span class="sr-only">Loading...</span>
                      </div>
                      <img id="p_modal_preview_img" src="" class="enlarge-person-photo" style="max-width: 100%; max-height: 100%; width: auto; height: auto; object-fit: contain; display: none; cursor: zoom-in;" alt="Preview" title="클릭하여 원본 사진 크게 보기">
                      <div id="p_modal_no_img" class="text-muted small">No Photo</div>
                    </div>
                    <div class="d-flex align-items-center justify-content-between w-100 pt-2 px-1" style="height: 44px;">
                      <button type="button" class="btn btn-sm btn-secondary font-weight-bold px-2 shadow-sm" id="btn_p_preview_prev" title="이전 이미지">&lt; 이전</button>
                      <button type="button" class="btn btn-xs btn-outline-info font-weight-bold py-1 px-2" id="btn_set_primary_person_photo" title="현재 보이는 사진을 대표 사진으로 설정">★ 대표 지정</button>
                      <span class="small font-weight-bold text-info" id="p_preview_counter">0 / 0</span>
                      <button type="button" class="btn btn-sm btn-secondary font-weight-bold px-2 shadow-sm" id="btn_p_preview_next" title="다음 이미지">다음 &gt;</button>
                    </div>
                  </div>

                  <div class="col-md-8 pl-3 pr-2">
                    <div class="form-row mb-2">
                      <div class="col-md-4">
                        <label class="small font-weight-bold mb-1">도메인 (Domain)</label>
                        <select class="form-control form-control-sm" id="p_edit_domain">
                          <option value="JAV" selected>JAV</option>
                          <option value="WESTERN">WESTERN</option>
                          <option value="GENERAL">GENERAL</option>
                        </select>
                      </div>
                      <div class="col-md-4">
                        <label class="small font-weight-bold mb-1">성별 (Gender)</label>
                        <select class="form-control form-control-sm" id="p_edit_gender">
                          <option value="female" selected>여성 (Female ♀)</option>
                          <option value="male">남성 (Male ♂)</option>
                          <option value="trans">트랜스 (Trans)</option>
                        </select>
                      </div>
                      <div class="col-md-4">
                        <label class="small font-weight-bold mb-1">고유 식별코드 (Code/ID)</label>
                        <input type="text" class="form-control form-control-sm bg-light" id="p_edit_idx" readonly placeholder="고유 식별코드">
                      </div>
                    </div>

                    <div class="form-row mb-2">
                      <div class="col-md-4"><label class="small font-weight-bold mb-1">원문 이름 (Name ORG)</label><input type="text" class="form-control form-control-sm" id="p_edit_name_org" placeholder="원문 표기 (한자/가나/영문)"></div>
                      <div class="col-md-4"><label class="small font-weight-bold mb-1">한국어 표기 (Name KO)</label><input type="text" class="form-control form-control-sm" id="p_edit_name_ko" placeholder="번역/한국어 표기명"></div>
                      <div class="col-md-4"><label class="small font-weight-bold mb-1">영문 이름 (Name EN)</label><input type="text" class="form-control form-control-sm" id="p_edit_name_en" placeholder="English Name"></div>
                    </div>

                    <div class="form-row mb-2">
                      <div class="col-md-6"><label class="small font-weight-bold mb-1">소속사 / 에이전시</label><input type="text" class="form-control form-control-sm" id="p_edit_agency" placeholder="소속사명"></div>
                      <div class="col-md-6"><label class="small font-weight-bold mb-1">생년월일 (Birth)</label><input type="text" class="form-control form-control-sm" id="p_edit_birth" placeholder="YYYY-MM-DD"></div>
                    </div>

                    <div class="form-row mb-2">
                      <div class="col-md-6"><label class="small font-weight-bold mb-1">신장 (Height, cm)</label><input type="number" class="form-control form-control-sm" id="p_edit_height" placeholder="165"></div>
                      <div class="col-md-6"><label class="small font-weight-bold mb-1">혈액형 (Blood)</label><input type="text" class="form-control form-control-sm" id="p_edit_blood" placeholder="A형 / B형 / O형 ..."></div>
                    </div>

                    <div class="form-group mb-2">
                      <label class="small font-weight-bold mb-1">취미 / 특기</label>
                      <input type="text" class="form-control form-control-sm" id="p_edit_hobby" placeholder="취미 및 특기 사항">
                    </div>

                    <div class="form-group mb-2">
                      <label class="small font-weight-bold mb-1">별칭 / 예명 목록 <span class="text-muted font-weight-normal">(쉼표 구분)</span></label>
                      <input type="text" class="form-control form-control-sm" id="p_edit_aliases" placeholder="예명 또는 별칭">
                    </div>

                    <div id="p_edit_av_spec_div" class="form-row mb-2 p-2 rounded" style="background: rgba(255,255,255,0.03); border: 1px dashed rgba(255,255,255,0.1);">
                      <div class="col-md-5"><label class="small font-weight-bold text-info mb-1">신체 사이즈 (B-W-H)</label><input type="text" class="form-control form-control-sm" id="p_edit_body_size" placeholder="예: B85-W58-H86"></div>
                      <div class="col-md-3"><label class="small font-weight-bold text-info mb-1">브라 컵 (Cup)</label><input type="text" class="form-control form-control-sm" id="p_edit_bra_size" placeholder="예: E컵"></div>
                      <div class="col-md-4"><label class="small font-weight-bold text-info mb-1">데뷔일 (Debut)</label><input type="text" class="form-control form-control-sm" id="p_edit_debut" placeholder="YYYY-MM-DD"></div>
                    </div>
                  </div>
                </div>

                <div class="form-row mb-2" id="p_gds_image_fields">
                  <div class="col-md-6"><label class="small font-weight-bold text-muted" id="lbl_p_edit_local_path">파일 상대 경로 (GDS)</label><input class="form-control form-control-sm" id="p_edit_local_img_path" placeholder="GDS 파일 상대 경로 없음"></div>
                  <div class="col-md-6"><label class="small font-weight-bold text-muted" id="lbl_p_gds_thumb_url">GDS 썸네일 URL</label><input class="form-control form-control-sm bg-light" id="p_edit_gdrive_thumb_url" readonly placeholder="GDS 썸네일 URL 없음"></div>
                </div>
                <input type="hidden" id="p_edit_google_fileid">
                <div class="form-row mb-2">
                  <div class="col-md-6"><label class="small text-muted" id="lbl_p_local_path">파일 상대 경로 (로컬)</label><input class="form-control form-control-sm bg-light" id="p_edit_storage_local_path" readonly placeholder="로컬 이미지 상대 경로 없음"></div>
                  <div class="col-md-6"><label class="small text-muted" id="lbl_p_official_local_url">이미지 서버 URL</label><input class="form-control form-control-sm bg-light" id="p_edit_official_local_url" readonly placeholder="이미지 서버 URL 없음"></div>
                </div>
                <div class="form-row mb-2">
                  <div class="col-md-6"><label class="small text-muted" id="lbl_p_remote_path">파일 상대 경로 (구글 드라이브)</label><input class="form-control form-control-sm bg-light" id="p_edit_storage_remote_path" readonly placeholder="구글 드라이브 이미지 상대 경로 없음"></div>
                  <div class="col-md-6"><label class="small text-muted" id="lbl_p_official_gdrive_url">구글 드라이브 썸네일 URL</label><input class="form-control form-control-sm bg-light" id="p_edit_official_gdrive_url" readonly placeholder="구글 드라이브 썸네일 URL 없음"></div>
                </div>
                <input type="hidden" id="p_edit_custom_user_google_fileid">

                <div class="form-group mb-2">
                  <label class="small font-weight-bold mb-1">프로필 이미지 URLs <span class="text-muted font-weight-normal">(줄바꿈으로 구분)</span></label>
                  <textarea class="form-control form-control-sm" id="p_edit_site_img_urls" rows="2" placeholder="https://... (엔터로 여러 개)"></textarea>
                </div>

                <div class="form-group mb-2">
                  <label class="small font-weight-bold mb-1">정보 출처 URL</label>
                  <div class="input-group input-group-sm">
                    <input type="text" class="form-control bg-light" id="p_edit_info_url" readonly placeholder="정보 출처 링크가 없습니다.">
                    <div class="input-group-append">
                      <button class="btn btn-outline-info font-weight-bold" type="button" id="btn_open_person_info_url" title="새 탭에서 정보 출처 페이지 열기">🔗 열기</button>
                    </div>
                  </div>
                </div>

                <div id="p_merged_sub_actors_wrapper" class="form-group mb-2 p-2 rounded" style="background: rgba(0, 123, 255, 0.05); border: 1px solid rgba(0, 123, 255, 0.2); display: none;">
                  <div class="d-flex justify-content-between align-items-center mb-2">
                    <div>
                      <span class="badge badge-primary font-weight-bold mr-1">통합 인물</span>
                      <span class="small font-weight-bold text-info" id="p_merged_sub_count_text">총 0개 ID 병합됨</span>
                    </div>
                    <button type="button" class="btn btn-sm btn-outline-secondary font-weight-bold py-0 px-2" id="btn_toggle_sub_actors" style="font-size: 0.78rem;">상세 접기/펼치기</button>
                  </div>
                  <div id="p_merged_sub_badges_container" class="d-flex flex-wrap align-items-center mb-2"></div>
                  <div id="p_merged_sub_table_collapse" class="table-responsive border rounded" style="background: #16181b;">
                    <table class="table table-sm table-dark table-hover mb-0" style="font-size: 0.84rem;">
                      <thead>
                        <tr>
                          <th class="text-center" style="width: 50px;">사진</th>
                          <th style="width: 110px;">식별 ID</th>
                          <th>원문명 / 한국어명</th>
                          <th class="text-center" style="width: 90px;">상세</th>
                          <th class="text-center" style="width: 180px;">관리</th>
                        </tr>
                      </thead>
                      <tbody id="p_merged_sub_tbody"></tbody>
                    </table>
                  </div>
                </div>

                <div class="form-group mb-0 p-2 rounded" style="background: rgba(255,255,255,0.02); border: 1px solid rgba(255,255,255,0.08);">
                  <div class="d-flex justify-content-between align-items-center mb-1">
                    <label class="small font-weight-bold text-white mb-0">소장 출연작 목록 <span class="badge badge-success small ml-1" id="p_modal_works_count">0건</span></label>
                    <div>
                      <button type="button" class="btn btn-xs btn-outline-success font-weight-bold py-1 px-2" id="btn_search_actor_works" title="새 탭에서 이 배우의 작품 목록 검색 열기">🔍 작품 목록에서 검색 (새 탭)</button>
                    </div>
                  </div>
                  <div id="p_modal_works_container" class="d-flex flex-column align-items-stretch w-100" style="min-height: 32px;">
                    <span class="text-muted small py-1">등록된 소장 출연작이 없습니다. (작품 메타데이터 등록 시 자동 연계)</span>
                  </div>
                </div>
              </div>

              <div class="modal-footer py-2 d-flex justify-content-between flex-wrap" style="flex-shrink: 0;">
                <div class="d-flex align-items-center flex-wrap mb-1 mb-md-0">
                  <button type="button" class="btn btn-sm btn-outline-info font-weight-bold mr-2" id="btn_view_person_json">JSON 보기</button>
                  <button type="button" class="btn btn-sm btn-outline-success font-weight-bold" id="btn_open_person_crop_modal">사진 편집</button>
                  <button type="button" class="btn btn-sm btn-outline-primary font-weight-bold mr-2" id="btn_person_refresh_site" style="display: none;" title="원본 사이트(StashDB, TPDB)에서 최신 정보를 다시 조회하여 갱신합니다.">🔄 사이트 정보 갱신</button>
                  <div class="dropdown ml-2 person-manage-dropdown">
                    <button type="button" class="btn btn-sm btn-outline-primary custom-dropdown-toggle font-weight-bold py-1" id="btn_person_manage_toggle">⚙️ 관리 ▾</button>
                    <div class="dropdown-menu shadow">
                      <button type="button" class="dropdown-item btn_person_sync_image" title="현재 인물의 공식 이미지를 개인 저장소와 동기화합니다. 기존 이미지는 유지합니다.">🖼️ 이미지 동기화</button>
                      <button type="button" class="dropdown-item" id="btn_sync_actor_works" title="현재 인물의 등록된 소장 출연작을 검증하고 갱신합니다.">🎬 출연작 동기화</button>
                    </div>
                  </div>
                  <div class="btn-group ml-2">
                    <button type="button" class="btn btn-sm btn-outline-warning dropdown-toggle font-weight-bold" data-toggle="dropdown">사용자 데이터 초기화</button>
                    <div class="dropdown-menu dropdown-menu-right">
                      <button type="button" class="dropdown-item btn_person_reset_user" data-reset-type="text">텍스트 편집 초기화</button>
                      <button type="button" class="dropdown-item btn_person_reset_user" data-reset-type="image">사용자 이미지 초기화</button>
                      <div class="dropdown-divider"></div>
                      <button type="button" class="dropdown-item text-danger btn_person_reset_user" data-reset-type="all">전체 사용자 데이터 초기화</button>
                    </div>
                  </div>
                </div>
                <div>
                  <button type="button" class="btn btn-sm btn-secondary" data-dismiss="modal">취소</button>
                  <button type="button" class="btn btn-sm btn-primary font-weight-bold ml-1" id="btn_person_save">저장</button>
                </div>
              </div>

            </div>
          </div>
        </div>`);
    }
}

function getOrCreateModal(baseModalId) {
    var $base = $(baseModalId);
    if (!$base.hasClass('show')) {
        return $base;
    }

    var cloneId = baseModalId.replace('#', '') + '_layer_' + Date.now();
    var isPerson = baseModalId.indexOf('person') !== -1;
    var contentClass = isPerson ? 'person-modal-content' : 'db-modal-content';

    var $clone = $base.clone(false).attr('id', cloneId).addClass('dynamic-modal-clone');
    $clone.removeClass('show in').css('display', 'none').removeAttr('aria-modal').attr('aria-hidden', 'true');
    $clone.find('.modal-content').addClass(contentClass);
    if (baseModalId === '#dbEditModal') {
        $clone.find('.modal-body-overlay').remove();
        // clone(false) copies busy markup/disabled inputs, but not their jQuery data.
        $base.find('button').each(function(index) {
            var original = $(this).data('orig-html');
            if (original) $clone.find('button').eq(index).html(original);
        });
    }

    var $baseDialog = $base.find('.modal-dialog');
    var $cloneDialog = $clone.find('.modal-dialog');
    var $baseContent = $base.find('.modal-content');
    var $cloneContent = $clone.find('.modal-content');

    if ($baseDialog.length && $baseDialog[0].style.position === 'fixed') {
        var rect = $baseDialog[0].getBoundingClientRect();
        var newLeft = Math.min(window.innerWidth - 300, rect.left + 25);
        var newTop = Math.min(window.innerHeight - 200, rect.top + 25);
        $cloneDialog.css({
            position: 'fixed',
            margin: '0',
            left: newLeft + 'px',
            top: newTop + 'px',
            width: $baseContent.outerWidth() + 'px',
            maxWidth: 'none',
            transform: 'none'
        });
        $cloneContent.css({
            width: $baseContent.outerWidth() + 'px',
            height: $baseContent.outerHeight() + 'px'
        });
    }

    $clone.on('click', '[data-dismiss="modal"]', function(e){
        e.preventDefault();
        e.stopPropagation();
        $clone.modal('hide');
    });

    // Cloned person works are rendered afresh; do not duplicate collapse IDs or stale rows.
    if (isPerson) {
        $clone.find('#p_modal_works_container').empty();
        $clone.find('#p_modal_works_count').empty();
    }
    $('body').append($clone);
    $clone.on('hidden.bs.modal', function(){
        $(this).remove();
    });
    return $clone;
}

function update_modal_image_preview($modal) {
    $modal = $modal || $('#dbEditModal');
    var images = $modal.data('preview_images') || modal_preview_images || [];
    var idx = ($modal.data('preview_idx') !== undefined) ? parseInt($modal.data('preview_idx'), 10) : 0;

    if (idx < 0) idx = 0;
    if (images.length > 0 && idx >= images.length) idx = images.length - 1;

    modal_preview_images = images;
    modal_preview_idx = idx;
    $modal.data('preview_idx', idx);

    var $img = $modal.find('#preview_modal_img');
    var $noImg = $modal.find('#preview_no_img');
    var $spinner = $modal.find('#preview_modal_spinner');
    var $counter = $modal.find('#preview_counter');
    var $badge = $modal.find('#preview_img_type');
    var $btnPrev = $modal.find('#btn_preview_prev');
    var $btnNext = $modal.find('#btn_preview_next');

    if (images.length === 0) {
        $spinner.hide();
        $img.attr('src', '').attr('data-src', '').removeData('src').hide();
        $noImg.show();
        $counter.text('0 / 0');
        renderImageOverlayBadge($badge, {type: 'No Image'});
        $btnPrev.prop('disabled', true);
        $btnNext.prop('disabled', true);
    } else {
        var cur = images[idx];
        $noImg.hide();

        if ($img.attr('src') === cur.url && $img[0] && $img[0].complete && $img[0].naturalWidth > 0) {
            $spinner.hide();
            $img.css('opacity', '1').show();
        } else {
            $spinner.stop(true, true).fadeIn(120);
            $img.css('opacity', '0.55').show();

            $img.off('load.prev_img error.prev_img').on('load.prev_img', function() {
                $spinner.stop(true, true).fadeOut(140);
                $noImg.hide();
                $img.css('opacity', '1').show();
            }).on('error.prev_img', function() {
                if ($img.attr('data-src') !== cur.url) return;
                $spinner.stop(true, true).hide();
                $img.hide();
                $noImg.show();
            });

            $img.attr('src', cur.url).attr('data-src', cur.url).data('src', cur.url);

            if ($img[0] && $img[0].complete && $img[0].naturalWidth > 0) {
                $spinner.hide();
                $img.css('opacity', '1');
            }
        }

        // Item sources load only when selected; person/lightbox preloading stays independent.

        $counter.text((idx + 1) + ' / ' + images.length);
        renderImageOverlayBadge($badge, cur, 'Poster');

        $btnPrev.prop('disabled', images.length <= 1);
        $btnNext.prop('disabled', images.length <= 1);
    }
}

function update_p_modal_image_preview($modal) {
    $modal = $modal || $('#personEditModal');
    var images = $modal.data('p_preview_images') || p_modal_preview_images || [];
    var idx = ($modal.data('p_preview_idx') !== undefined) ? parseInt($modal.data('p_preview_idx'), 10) : 0;

    if (idx < 0) idx = 0;
    if (images.length > 0 && idx >= images.length) idx = images.length - 1;

    p_modal_preview_images = images;
    p_modal_preview_idx = idx;
    $modal.data('p_preview_idx', idx);

    var $img = $modal.find('#p_modal_preview_img');
    var $noImg = $modal.find('#p_modal_no_img');
    var $spinner = $modal.find('#p_modal_spinner');
    var $counter = $modal.find('#p_preview_counter');
    var $pBadge = $modal.find('#p_preview_img_type');
    var $btnPrev = $modal.find('#btn_p_preview_prev');
    var $btnNext = $modal.find('#btn_p_preview_next');

    if (images.length === 0) {
        $spinner.hide();
        $img.attr('src', '').attr('data-src', '').removeData('src').hide();
        $noImg.show();
        $counter.text('0 / 0');
        renderImageOverlayBadge($pBadge, {type: 'No Photo'});
        $btnPrev.prop('disabled', true);
        $btnNext.prop('disabled', true);
    } else {
        var cur = images[idx];
        $noImg.hide();

        if ($img.attr('src') === cur.url && $img[0] && $img[0].complete && $img[0].naturalWidth > 0) {
            $spinner.hide();
            $img.css('opacity', '1').show();
        } else {
            $spinner.stop(true, true).fadeIn(120);
            $img.css('opacity', '0.55').show();

            $img.off('load.p_prev_img error.p_prev_img').on('load.p_prev_img error.p_prev_img', function() {
                $spinner.stop(true, true).fadeOut(140);
                $img.css('opacity', '1');
            });

            $img.attr('src', cur.url).attr('data-src', cur.url).data('src', cur.url);

            if ($img[0] && $img[0].complete && $img[0].naturalWidth > 0) {
                $spinner.hide();
                $img.css('opacity', '1');
            }
        }

        if (typeof preloadAdjacentModalImages === 'function') preloadAdjacentModalImages(images, idx);

        $counter.text((idx + 1) + ' / ' + images.length);
        renderImageOverlayBadge($pBadge, cur, 'Photo');

        $btnPrev.prop('disabled', images.length <= 1);
        $btnNext.prop('disabled', images.length <= 1);
    }
}

function render_actor_badges($modal) {
    $modal = $modal || $('#dbEditModal');
    var actors = $modal.data('edit_actors') || current_edit_actors || [];
    current_edit_actors = actors;
    var actor_overrides = $modal.data('actor_overrides') || { included: [], excluded: [] };
    var str = '';
    if (actors.length === 0) {
        str = '<span class="text-muted small align-self-center mr-2">등록된 출연 배우가 없습니다.</span>';
    } else {
        for (var i = 0; i < actors.length; i++) {
            var a = actors[i];
            var display_name = (typeof a === 'object') ? (a.name_ko || a.name_org || '') : a;
            var sub_name = (typeof a === 'object' && a.name_org && a.name_org !== display_name) ? ' (' + a.name_org + ')' : '';
            var actor_idx = (typeof a === 'object') ? (a.actor_idx || a.person_idx || '') : '';

            var gender = (typeof a === 'object') ? (a.gender || (a.extra_info && a.extra_info.gender) || '') : '';
            var g_lower = String(gender).toLowerCase().trim();
            var gender_icon = '';

            if (g_lower === 'female' || g_lower === 'f' || g_lower === '여' || g_lower === '여성') {
                gender_icon = '<span class="font-weight-bold mr-1" style="color: #ff6b81; font-size: 1.1em; line-height: 1;" title="여성">♀</span>';
            } else if (g_lower === 'male' || g_lower === 'm' || g_lower === '남' || g_lower === '남성') {
                gender_icon = '<span class="font-weight-bold mr-1" style="color: #45aaf2; font-size: 1.1em; line-height: 1;" title="남성">♂</span>';
            }

            var is_manual = false;
            if (Array.isArray(actor_overrides.included)) {
                is_manual = actor_overrides.included.some(function(inc){
                    return (actor_idx && (inc.actor_idx === actor_idx || inc.person_idx === actor_idx)) ||
                           (a.name_org && inc.name_org === a.name_org);
                });
            }

            var badgeBorder = is_manual ? 'border: 1px solid #17a2b8;' : 'border: 1px solid #444c56;';
            str += '<span class="badge badge-secondary mr-2 mb-1 p-1 font-weight-normal d-inline-flex align-items-center" style="font-size: 0.9em; background-color: #2b3035; ' + badgeBorder + '">';
            str += gender_icon;
            str += '  <span class="actor-badge-clickable" data-actor-name="' + (a.name_org || display_name) + '" data-actor-idx="' + actor_idx + '" title="클릭하여 배우 상세 정보 열기">' + display_name + sub_name + '</span>';
            if (is_manual) {
                str += '  <span class="badge badge-info ml-1 px-1 py-0" style="font-size: 0.75em;" title="수동 지정 보호">수동</span>';
                str += '  <a href="#" class="text-warning ml-1 btn_release_actor_protection" data-idx="' + i + '" style="text-decoration: none; padding: 0 2px;" title="수동 보호 해제 (자동 관리로 전환)">&#x1F513;</a>';
            }
            str += '  <a href="#" class="text-white ml-2 btn_remove_actor font-weight-bold" data-idx="' + i + '" style="text-decoration: none; padding: 0 4px;" title="삭제">&times;</a>';
            str += '</span>';
        }
    }

    if (Array.isArray(actor_overrides.excluded) && actor_overrides.excluded.length > 0) {
        str += '<div class="w-100 mt-2 small text-muted d-flex flex-wrap align-items-center">';
        str += '<span class="mr-2 text-warning font-weight-bold">수동 제외:</span>';
        for (var j = 0; j < actor_overrides.excluded.length; j++) {
            var exc = actor_overrides.excluded[j];
            var excName = exc.name_ko || exc.name_org || exc.actor_idx || '이름 없음';
            str += '<span class="badge badge-dark mr-1 mb-1 p-1 border border-secondary text-light">';
            str += excName;
            str += ' <a href="#" class="text-success ml-1 btn_restore_actor font-weight-bold" data-exc-idx="' + j + '" title="제외 해제 / 복원" style="text-decoration: none;">&#x21A9; 취소</a>';
            str += '</span>';
        }
        str += '</div>';
    }

    $modal.find('#edit_actors_badges').html(str);
}

function formatActorLocalUrl(local_path, domain) {
    if (!local_path || typeof local_path !== 'string') return '';
    var clean = local_path.trim();
    if (!clean || clean.toLowerCase() === 'null' || clean.toLowerCase() === 'none') return '';
    if (clean.startsWith('http://') || clean.startsWith('https://')) return clean;

    var parts = clean.replace(/\\/g, '/').split('/').filter(Boolean);
    var subRel = (parts.length >= 2) ? (parts[parts.length - 2] + '/' + parts[parts.length - 1]) : parts.join('/');

    var dom = String(domain || 'JAV').toUpperCase();
    var actorFolder = (dom === 'WESTERN') ? 'western/actors' : 'jav/actors';
    return '/images/' + actorFolder + '/' + subRel;
}

function normalizeDbEditPayload(row, srcJson, $modal) {
    var payload = srcJson && typeof srcJson === 'object' ? JSON.parse(JSON.stringify(srcJson)) : {};
    var $m = $modal || $('#dbEditModal');
    var code = ($m.find('#edit_code').val() || row.code || '').trim();

    payload.extra_info = (srcJson && srcJson.extra_info) ? JSON.parse(JSON.stringify(srcJson.extra_info)) : (row.extra_info || {});
    delete payload.extra_info.actor_cache;

    payload.spec_data = (srcJson && srcJson.spec_data) ? JSON.parse(JSON.stringify(srcJson.spec_data)) : (row.spec_data || {});
    payload.original = (srcJson && srcJson.original) ? JSON.parse(JSON.stringify(srcJson.original)) : (row.original || {});
    if (!payload.original.thumb) payload.original.thumb = {};

    var edited_poster = $m.find('#edit_poster_url').val().trim();
    var edited_landscape = $m.find('#edit_landscape_url').val().trim();
    var edited_trailer = $m.find('#edit_trailer_url').val().trim();
    var fanarts_text = $m.find('#edit_fanarts').val().split(/\r?\n/).map(function(v){ return v.trim(); }).filter(Boolean);

    var final_p = $m.find('#edit_poster_url_final').val().trim();
    var final_pl = $m.find('#edit_landscape_url_final').val().trim();

    payload.code = code;
    payload.category = row.category || payload.category || get_list_context().category || 'JAV_CEN';
    payload.ui_code = $m.find('#edit_ui_code').val().trim() || code;
    payload.site = $m.find('#edit_site').val().trim() || (row.site || '');
    payload.title = $m.find('#edit_title').val().trim() || row.title || code;
    payload.tagline = $m.find('#edit_tagline').val().trim();
    payload.originaltitle = row.originaltitle || payload.originaltitle || code;
    payload.plot = $m.find('#edit_plot').val().trim();
    payload.mpaa = $m.find('#edit_mpaa').val().trim();
    payload.director = $m.find('#edit_director').val().trim();
    payload.studio = $m.find('#edit_studio').val().trim();
    payload.series = $m.find('#edit_series').val().trim();
    payload.premiered = $m.find('#edit_premiered').val().trim();

    var ratingInputVal = parseFloat($m.find('#edit_rating').val());
    payload.rating = isNaN(ratingInputVal) ? 0.0 : ratingInputVal;
    payload.rating_votes = (srcJson && srcJson.rating_votes) ? srcJson.rating_votes : (row.rating_votes || 0);
    payload.ratings = payload.rating > 0 ? [{
        name: payload.site || 'dmm',
        value: payload.rating,
        votes: payload.rating_votes,
        max: 5
    }] : [];

    var yearVal = parseInt($m.find('#edit_year').val(), 10);
    payload.year = isNaN(yearVal) ? 0 : yearVal;

    var runtimeVal = parseInt($m.find('#edit_runtime').val(), 10);
    payload.runtime = isNaN(runtimeVal) ? 0 : runtimeVal;

    payload.thumb = [];
    if (final_pl) payload.thumb.push({ aspect: 'landscape', value: final_pl, site: payload.site });
    if (final_p) payload.thumb.push({ aspect: 'poster', value: final_p, site: payload.site });

    if (edited_poster && !isLocalServerMediaUrl(edited_poster) && edited_poster.indexOf('/metadata/normal/') === -1) {
        payload.original.thumb.poster = edited_poster;
    } else if (!edited_poster) {
        payload.original.thumb.poster = '';
    }

    if (edited_landscape && !isLocalServerMediaUrl(edited_landscape) && edited_landscape.indexOf('/metadata/normal/') === -1) {
        payload.original.thumb.landscape = edited_landscape;
    } else if (!edited_landscape) {
        payload.original.thumb.landscape = '';
    }

    if (edited_trailer) {
        payload.original.extras = [{
            content_url: edited_trailer,
            content_type: 'trailer'
        }];
        payload.extras = [{
            mode: 'mp4',
            title: payload.title || payload.tagline,
            content_url: getDisplayMediaUrl(edited_trailer, payload.site, 'video'),
            content_type: 'trailer'
        }];
    } else {
        payload.original.extras = [];
        payload.extras = [];
    }

    payload.original.fanart = fanarts_text;

    // 공식 원본 예고편은 원문 백업(original.extras)에 보존
    if (edited_trailer) {
        payload.original.extras = [{
            content_url: edited_trailer,
            content_type: 'trailer'
        }];
    } else {
        payload.original.extras = [];
    }

    // 최종 재생용 extras 구성: 저장된 비디오 스트림 주소(프리뷰 또는 저장된 트레일러)를 최우선 적용
    var activeStreamUrl = $m.find('#edit_preview_url').val() ? $m.find('#edit_preview_url').val().trim() : '';

    if (activeStreamUrl) {
        var videoTitlePrefix = (payload.extra_info && payload.extra_info.preview_clip) ? '[Preview] ' : '';
        payload.extras = [{
            mode: 'mp4',
            title: videoTitlePrefix + (payload.title || payload.tagline || payload.originaltitle),
            content_url: activeStreamUrl,
            content_type: 'trailer'
        }];

        if (payload.extra_info && payload.extra_info.preview_clip) {
            payload.extra_info.preview_clip.stream_url = activeStreamUrl;
        }
        if (payload.extra_info && payload.extra_info.trailer_video) {
            payload.extra_info.trailer_video.stream_url = activeStreamUrl;
        }
    } else if (edited_trailer) {
        // 저장된 영상이 없는 경우에만 원본 트레일러 URL을 폴백으로 적용
        payload.extras = [{
            mode: 'mp4',
            title: payload.title || payload.tagline || payload.originaltitle,
            content_url: getDisplayMediaUrl(edited_trailer, payload.site, 'video'),
            content_type: 'trailer'
        }];
    } else {
        payload.extras = [];
    }

    var preservedInfoUrl = (srcJson && srcJson.extra_info && srcJson.extra_info.info_url) ||
                           (row && row.info_url) ||
                           $m.find('#edit_info_url').val().trim() || '';
    payload.extra_info.info_url = preservedInfoUrl;

    var genreText = $m.find('#edit_genres').val().trim();
    if (genreText) {
        payload.genre = genreText.split(',').map(function(g){ return g.trim(); }).filter(Boolean);
    } else {
        payload.genre = [];
    }

    payload.tag = Array.isArray(srcJson.tag) ? srcJson.tag.slice() : (Array.isArray(row.tag) ? row.tag.slice() : []);

    var modalActors = $m.data('edit_actors') || current_edit_actors || [];
    payload.actor = modalActors.map(function(a){
        if (typeof a === 'string') return { name: a, name_org: a, name_ko: '', name_en: '', gender: '', role: '출연' };
        var dName = a.name || a.name_ko || a.name_org || '';
        return {
            name: dName,
            name_org: a.name_org || '',
            name_ko: a.name_ko || '',
            name_en: a.name_en || '',
            thumb: a.thumb || '',
            actor_idx: a.actor_idx || a.person_idx || '',
            gender: a.gender || '',
            role: a.role || '출연'
        };
    });

    var initialOverrides = $m.data('initial_overrides') || { included: [], excluded: [] };
    var currentOverrides = $m.data('actor_overrides') || { included: [], excluded: [] };

    var initInc = Array.isArray(initialOverrides.included) ? initialOverrides.included : [];
    var initExc = Array.isArray(initialOverrides.excluded) ? initialOverrides.excluded : [];
    var currInc = Array.isArray(currentOverrides.included) ? currentOverrides.included : [];
    var currExc = Array.isArray(currentOverrides.excluded) ? currentOverrides.excluded : [];

    function overrideMatches(a, b) {
        if (!a || !b) return false;
        var a_idx = (a.actor_idx || a.person_idx || '').toString().trim();
        var b_idx = (b.actor_idx || b.person_idx || '').toString().trim();
        if (a_idx && b_idx) return a_idx.toLowerCase() === b_idx.toLowerCase();
        var a_name = (a.name_org || a.name || '').toString().trim();
        var b_name = (b.name_org || b.name || '').toString().trim();
        if (a_name && b_name) return a_name === b_name;
        var a_ko = (a.name_ko || '').toString().trim();
        var b_ko = (b.name_ko || '').toString().trim();
        if (a_ko && b_ko) return a_ko === b_ko;
        return false;
    }

    var released = initInc.filter(function(i){
        return !currInc.some(function(c){ return overrideMatches(i, c); });
    });
    var unexcluded = initExc.filter(function(i){
        return !currExc.some(function(c){ return overrideMatches(i, c); });
    });

    payload._actor_edit_delta = {
        included: currInc,
        excluded: currExc,
        released: released,
        unexcluded: unexcluded
    };

    return payload;
}

$(document).ready(function(){
    injectDbModals();
    var current_sub = get_current_module_sub();
    var is_person_page = get_list_context().type === 'person';
    var storage_pfx = is_person_page ? ('person_' + current_sub + '_') : (current_sub + '_dblist_');

    // DB 기본 설정 패널 접힘 상태 복원
    if ($('#setting_collapse_box').length > 0) {
        var saved_collapse = localStorage.getItem(storage_pfx + 'setting_collapse');
        if (saved_collapse === 'show') {
            $('#setting_collapse_box').addClass('show');
            $('#btn_toggle_setting').removeClass('collapsed').attr('aria-expanded', 'true');
        } else {
            $('#setting_collapse_box').removeClass('show');
            $('#btn_toggle_setting').addClass('collapsed').attr('aria-expanded', 'false');
        }
    }

    // 상단 배치 제어 패널 접힘 상태 및 설정값 복원
    if ($('#batch_collapse_box').length > 0) {
        var saved_batch_collapse = localStorage.getItem(storage_pfx + 'batch_collapse');
        if (saved_batch_collapse === 'show') {
            $('#batch_collapse_box').addClass('show');
            $('#btn_toggle_batch').removeClass('collapsed').attr('aria-expanded', 'true');
        } else {
            $('#batch_collapse_box').removeClass('show');
            $('#btn_toggle_batch').addClass('collapsed').attr('aria-expanded', 'false');
        }

        // 배치 작업 폼 설정값 복원
        var batchFields = ['batch_target_scope', 'batch_mode', 'batch_delay'];
        for (var b = 0; b < batchFields.length; b++) {
            var bFid = batchFields[b];
            var savedBVal = localStorage.getItem(storage_pfx + bFid);
            if (savedBVal !== null) {
                var $batchField = $('#' + bFid);
                if ($batchField.is('select') && $batchField.find('option[value="' + savedBVal.replace(/"/g, '\\"') + '"]').length === 0) {
                    localStorage.removeItem(storage_pfx + bFid);
                    if (bFid === 'batch_mode') $batchField.val('');
                } else {
                    $batchField.val(savedBVal);
                }
            }
        }

        var savedAutoScroll = localStorage.getItem(storage_pfx + 'batch_log_autoscroll');
        if (savedAutoScroll !== null) {
            $('#batch_log_autoscroll').prop('checked', savedAutoScroll === 'true');
        }

        // 페이지 진입 즉시 이전 배치 상태 동기화 및 SSE 연결
        syncBatchStatus();
        connectBatchSSE();
    }

    // 엔진 설정 뷰 또는 초기 검색 실행
    if ($('#meta_db_engine_sqlite_div').length > 0) {
        $('#btn_transfer_stop').hide();
        $('#btn_db_import_stop').hide();

        var current_engine = $('input[type=radio][name="meta_db_engine_type"]:checked').val() || 'sqlite';
        set_db_engine_view(current_engine);

        $('input[type=radio][name="meta_db_engine_type"]').change(function(){
            set_db_engine_view(this.value);
        });
    }
    else if ($('#list_div').length > 0) {
        if (typeof window.__mainDbGlobalRequestSearch === 'function') {
            window.globalRequestSearch = window.__mainDbGlobalRequestSearch;
        }
        triggerInitialSearchOnce();
    }

    // 저장된 모드 적용 이후 현재 선택값과 설명/옵션 패널을 항상 동기화
    if ($('#batch_mode').length > 0) {
        updateBatchDelayInputState();
        renderBatchDynamicOptions();
    }
});

// DB 기본 설정 패널 펼침/접힘 토글 시 상태 저장
$(document).on('click', '#btn_toggle_setting', function(){
    var current_sub = get_current_module_sub();
    var is_person_page = get_list_context().type === 'person';
    var storage_pfx = is_person_page ? ('person_' + current_sub + '_') : (current_sub + '_dblist_');
    var willExpand = $(this).hasClass('collapsed');
    localStorage.setItem(storage_pfx + 'setting_collapse', willExpand ? 'show' : 'hide');
});

// 상단 배치 제어 패널 부트스트랩 이벤트 기반 상태 저장
$(document).on('shown.bs.collapse', '#batch_collapse_box', function () {
    var storage_pfx = get_storage_prefix();
    localStorage.setItem(storage_pfx + 'batch_collapse', 'show');
    $('#btn_toggle_batch').removeClass('collapsed').attr('aria-expanded', 'true');
});

$(document).on('hidden.bs.collapse', '#batch_collapse_box', function () {
    var storage_pfx = get_storage_prefix();
    localStorage.setItem(storage_pfx + 'batch_collapse', 'hide');
    $('#btn_toggle_batch').addClass('collapsed').attr('aria-expanded', 'false');
});

// 배치 작업 폼 설정값 변경 시 저장
$(document).on('change input', '#batch_target_scope, #batch_mode, #batch_delay', function(){
    var storage_pfx = get_storage_prefix();
    localStorage.setItem(storage_pfx + $(this).attr('id'), $(this).val());
});

// 사이트 조회가 없는 배치 모드는 실제 딜레이가 0초이므로 입력 그룹 전체를 숨긴다.
function batchHasFixedDelay(mode) {
    return ['missing', 'media_sync', 'person_image_sync', 'works_sync'].indexOf(mode) !== -1;
}

function updateBatchDelayInputState() {
    var mode = $('#batch_mode').val();
    var $input = $('#batch_delay');
    if (!$input.length) return;
    var prefix = get_storage_prefix();
    var previous = $input.data('delay-mode');
    if (previous && previous !== mode && !batchHasFixedDelay(previous)) {
        localStorage.setItem(prefix + 'batch_delay_mode_' + previous, $input.val());
    }
    if (batchHasFixedDelay(mode)) {
        $('#batch_delay_setting').hide();
        $input.val('0').prop('disabled', true);
    } else {
        $('#batch_delay_setting').show();
        $input.prop('disabled', false);
        if (previous !== mode) {
            var saved = localStorage.getItem(prefix + 'batch_delay_mode_' + mode);
            // First load may still have the legacy per-track delay key.
            if (saved === null && !previous) saved = localStorage.getItem(prefix + 'batch_delay');
            $input.val(saved !== null ? saved : (get_batch_type() === 'person' ? '0.5' : '2.0'));
        }
    }
    $input.data('delay-mode', mode);
}

// 모드별 설명 및 특화 동적 옵션 렌더러
function renderBatchDynamicOptions() {
    var $panel = $('#batch_dynamic_options_panel');
    if ($panel.length === 0) return;

    var bType = get_batch_type();
    var mode = $('#batch_mode').val();

    var descText = '';
    var optionsHtml = '';

    if (bType === 'person') {
        if (mode === 'person_image_sync') {
            descText = '💡 배우 프로필 사진을 개인 저장소(구글 드라이브 / 로컬 이미지 서버)로 다운로드하여 영구 보관용 썸네일로 동기화합니다.';
            optionsHtml += '<div class="custom-control custom-checkbox mr-3 mb-1">';
            optionsHtml += '  <input type="checkbox" class="custom-control-input" id="opt_person_skip_existing" data-opt-key="person_skip_existing" checked>';
            optionsHtml += '  <label class="custom-control-label small font-weight-bold text-light" for="opt_person_skip_existing" style="cursor: pointer;">기존 파일 덮어쓰기 금지 (새 버전은 별도 저장·DB 갱신)</label>';
            optionsHtml += '</div>';
        } else if (mode === 'works_sync') {
            descText = '💡 전체 등록 작품·인물 대상: 작품–인물 관계 복구 + 최신 인물 표시 정보 동기화 + 출연작·통계 전수 재구축. 하단 검색조건/딜레이 미적용.';
            optionsHtml += '<div class="custom-control custom-checkbox mr-3 mb-1">';
            optionsHtml += '  <input type="checkbox" class="custom-control-input" id="opt_works_sync_clean_orphan" data-opt-key="works_sync_clean_orphan" checked>';
            optionsHtml += '  <label class="custom-control-label small font-weight-bold text-light" for="opt_works_sync_clean_orphan" style="cursor: pointer;">오래된 관계·출연작 정리 포함 (확인된 출연진 변경에 한해 관계 삭제, OFF는 기존 관계·출연작 보존)</label>';
            optionsHtml += '</div>';
        } else if (mode === 'western_person_refresh') {
            descText = '💡 StashDB / ThePornDB 원본 사이트에 접속하여 서양 인물의 최신 프로필(신체 사이즈, 생년월일, 국적, 별칭, 사진 목록 등)을 일괄 갱신합니다.';
            optionsHtml += '<div class="custom-control custom-checkbox mr-3 mb-1">';
            optionsHtml += '  <input type="checkbox" class="custom-control-input" id="opt_western_protect_manual" data-opt-key="western_protect_manual" checked>';
            optionsHtml += '  <label class="custom-control-label small font-weight-bold text-light" for="opt_western_protect_manual" style="cursor: pointer;">수동 편집 데이터 보호 (사용자가 직접 수정한 필드는 덮어쓰지 않음)</label>';
            optionsHtml += '</div>';
            optionsHtml += '<div class="custom-control custom-checkbox mr-3 mb-1">';
            optionsHtml += '  <input type="checkbox" class="custom-control-input" id="opt_western_skip_existing" data-opt-key="western_skip_existing" checked>';
            optionsHtml += '  <label class="custom-control-label small font-weight-bold text-light" for="opt_western_skip_existing" style="cursor: pointer;">기존 이미지 존재 시 이미지 처리 생략 (구글 드라이브는 File ID만 갱신)</label>';
            optionsHtml += '</div>';
        }
    } else {
        if (mode === 'missing') {
            descText = '💡 저장된 DB 자료로 인물·장르·Western UI Code·누락된 DMM 작품 타입을 복구합니다. 장르 번역은 유지하며 메타 사이트 재조회·미디어 작업·작업 간 딜레이는 없습니다.';
        } else if (mode === 'media_sync') {
            descText = '💡 실제 개인 저장소 파일 목록을 기준으로 이미지·영상 등록만 DB와 대조합니다. 사이트 조회·파일 변경·일반 메타 보정·작업 간 딜레이는 없습니다.';
        } else if (mode === 'media_reprocess') {
            descText = '💡 모달의 이미지/미디어 재처리와 동일하게 출처 사이트에서 이미지 정보를 다시 가져와 기존 일반 이미지와 공식 트레일러를 다시 처리합니다. 사용자 이미지와 기존 프리뷰는 보호하며, 저장 방식과 이미지 처리 설정을 따릅니다.';
        } else if (mode === 'in_place') {
            descText = '💡 현재 출처 사이트의 최신 웹페이지 정보로 메타데이터 전체를 새로고침합니다.';
        } else if (mode === 'auto_search') {
            descText = '💡 사이트 우선순위에 따라 전체 사이트를 다시 검색하여 최신 메타데이터로 갱신합니다.';
        }
        if (mode === 'in_place' || mode === 'auto_search') {
            descText += ' 기존 프리뷰는 보호하며, 원본 영상 경로가 없는 배치에서는 프리뷰를 강제 재생성하지 않습니다.';
            optionsHtml += '<div class="custom-control custom-checkbox mr-3 mb-1">';
            optionsHtml += '  <input type="checkbox" class="custom-control-input" id="opt_reuse_existing_media" data-opt-key="reuse_existing_media">';
            optionsHtml += '  <label class="custom-control-label small font-weight-bold text-light" for="opt_reuse_existing_media" style="cursor: pointer;">기존 미디어(이미지/트레일러/프리뷰) 재사용</label>';
            optionsHtml += '</div>';
        }
    }

    $('#batch_mode_desc_text').text(descText);
    $('#batch_mode_options_container').html(optionsHtml);
}

$(document).on('change', '#batch_mode', function(){
    updateBatchDelayInputState();
    renderBatchDynamicOptions();
});

// 페이지 로드 시 모드에 따른 초기 딜레이 상태 및 동적 옵션 반영
$(document).ready(function(){
    if ($('#batch_mode').length > 0) {
        updateBatchDelayInputState();
        renderBatchDynamicOptions();
    }
});

$(document).on('change', '#batch_log_autoscroll', function(){
    var storage_pfx = get_storage_prefix();
    localStorage.setItem(storage_pfx + 'batch_log_autoscroll', $(this).is(':checked') ? 'true' : 'false');
});

// 현재 페이지에 맞는 배치 트랙('item' vs 'person') 자동 판별 헬퍼
function get_batch_type() {
    var ctx = (typeof get_list_context === 'function') ? get_list_context() : null;
    if (ctx) return ctx.type === 'person' ? 'person' : 'item';
    return $('#batch_mode').val() === 'person_image_sync' ? 'person' : 'item';
}

// 하단 체크박스 선택 변경 시 배치 대상 수량 실시간 표시 및 작업 트리거
function triggerBatchRefresh(actionType) {
    var bType = get_batch_type();
    var bLabel = (bType === 'person') ? '인물' : '영상 메타';

    var checkedCodes = [];
    $('.meta-item-chk:checked').each(function(){
        var v = $(this).val();
        var category = ($(this).attr('data-category') || '').toUpperCase();
        var uiCode = $(this).attr('data-ui-code') || v;
        if (v) {
            checkedCodes.push({
                code: v,
                ui_code: uiCode,
                category: category
            });
        }
    });

    var targetScope = $('#batch_target_scope').val() || 'auto';
    var savedStatus = batchSnapshotStatus[bType];
    if (actionType === 'resume' && (!savedStatus || !savedStatus.can_resume || !savedStatus.mode)) {
        notify('재개 가능한 저장 작업을 확인하지 못했습니다. 상태를 다시 확인하세요.', 'warning');
        syncBatchStatus();
        return;
    }
    var refreshMode = actionType === 'resume' ? savedStatus.mode : $('#batch_mode').val();
    if (!refreshMode) {
        notify('작업 모드를 다시 선택하거나 작업을 초기화하세요.', 'warning');
        return;
    }
    var delayVal = actionType === 'resume' ? savedStatus.delay : parseFloat($('#batch_delay').val());
    if (batchHasFixedDelay(refreshMode)) delayVal = 0;
    if (delayVal == null || !isFinite(delayVal)) delayVal = bType === 'person' ? 0.5 : 2.0;

    // 하단 검색 폼의 현재 필터 상태를 추출
    var currentContext = get_list_context();
    var searchCategory = ($('#search_category').length > 0 ? $('#search_category').val() : currentContext.category) || 'AV_ALL';
    var searchDomain = $('#search_domain').val() || 'ALL';
    var searchSite = $('#search_site').val() || 'all';
    var searchStatus = $('#search_status').val() || 'all';
    var searchWord = $('#search_word').val() || '';
    var searchField = $('#search_field').val() || 'all';
    var searchOrder = $('#search_order').val() || 'desc';

    if (actionType === 'restart') {
        var isTargetChecked = (targetScope === 'selected' || (targetScope === 'auto' && checkedCodes.length > 0));
        var confirmMsg = isTargetChecked
            ? "선택한 " + checkedCodes.length + "건의 항목을 대상으로 " + bLabel + " 배치 작업을 시작하시겠습니까?"
            : "하단 검색 조건 일치 항목을 대상으로 " + bLabel + " 배치 작업을 시작하시겠습니까?";
        if (!confirm(confirmMsg)) return;
    }

    $('#batch_terminal_logs').html('<div style="color: #58a6ff;">[시스템] ' + bLabel + ' 배치 작업을 시작합니다. 서버 세션 연결 및 대상 항목 수집 중...</div>');
    $('#batch_badge_status').removeClass('badge-secondary badge-success badge-warning').addClass('badge-info').text('시작 중');
    $('#batch_current_code_text').text('대상 수집 중...');

    $('#btn_batch_start').hide();
    $('#batch_resume_btn_group').hide();
    $('#btn_batch_stop').show();
    batchStartInFlight = true;
    $('#btn_batch_reset_panel').prop('disabled', true);

    connectBatchSSE();

    // 동적 패널에 렌더링된 모드별 옵션값 수집
    var batchOptions = {};
    $('#batch_mode_options_container input[type="checkbox"]').each(function(){
        var optKey = $(this).attr('data-opt-key') || $(this).attr('id');
        if (optKey) {
            batchOptions[optKey] = $(this).is(':checked');
        }
    });
    if (actionType === 'resume') batchOptions = savedStatus.batch_options || {};

    var searchPayload = {
        action: actionType,
        batch_type: bType,
        target_scope: targetScope,
        codes: checkedCodes,
        mode: refreshMode,
        delay: delayVal,
        batch_options: batchOptions,
        search_category: searchCategory,
        search_domain: searchDomain,
        search_site: searchSite,
        search_status: searchStatus,
        search_word: searchWord,
        search_field: searchField,
        search_order: searchOrder
    };

    globalSendCommand('db_batch_refresh_start', actionType, refreshMode, JSON.stringify(searchPayload), function(ret){
        batchStartInFlight = false;
        if (typeof notify === 'function') notify(ret && ret.msg || '배치 시작 결과를 확인할 수 없습니다.', ret && ret.ret === 'success' ? 'success' : 'warning');
        // A short job may have finished before the start acknowledgement.
        syncBatchStatus();
    }, searchPayload);
}

// 시작 버튼: 2중 실행 방지를 위한 즉시 전파 차단 적용
$(document).off('click', '#btn_batch_start').on('click', '#btn_batch_start', function(e){
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    triggerBatchRefresh('restart');
});

// 재개 버튼: 중단된 인덱스부터 이어서 시작
$(document).off('click', '#btn_batch_resume').on('click', '#btn_batch_resume', function(e){
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    triggerBatchRefresh('resume');
});

// 재시작 버튼: 처음 항목부터 새로 시작
$(document).off('click', '#btn_batch_restart').on('click', '#btn_batch_restart', function(e){
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    triggerBatchRefresh('restart');
});

// 실행 중 초기화는 클라이언트와 서버 양쪽에서 차단한다.
$(document).off('click', '#btn_batch_reset_panel').on('click', '#btn_batch_reset_panel', function(e){
    e.preventDefault();
    e.stopPropagation();

    var bType = get_batch_type();
    var bLabel = (bType === 'person') ? '인물' : '영상 메타';
    if (batchSnapshotStatus[bType] && batchSnapshotStatus[bType].is_running) {
        if (typeof notify === 'function') notify('작업 실행 중에는 작업을 초기화할 수 없습니다. 먼저 작업을 중단하세요.', 'warning');
        return;
    }
    if (!confirm(bLabel + ' 배치 작업의 상태·진행률·로그·재개 큐만 초기화하시겠습니까? 상단 설정과 선택 항목은 유지됩니다.')) return;

    globalSendCommand('db_batch_refresh_reset', bType, null, null, function(ret){
        if (!ret || ret.ret !== 'success') {
            if (typeof notify === 'function') notify(ret && ret.msg || '작업 초기화 결과를 확인하지 못했습니다.', 'warning');
            syncBatchStatus();
            return;
        }
        if (typeof notify === 'function') notify(ret.msg || '작업 상태와 로그가 초기화되었습니다.', 'success');
        // Do not reset #batch_target_scope, #batch_mode, #batch_delay,
        // mode-specific checkboxes, selected rows, filters or localStorage.
        // The server emits a log-free SSE sync; this also refreshes polling UI.
        syncBatchStatus();
    }, { batch_type: bType });
});

// 가변 모드의 딜레이는 모드별로 보존한다. 숨겨진 고정 모드의 0초가 설정을 덮지 않는다.
$(document).off('input change', '#batch_delay').on('input change', '#batch_delay', function(){
    var mode = $('#batch_mode').val();
    if (batchHasFixedDelay(mode)) return;
    var storage_pfx = get_storage_prefix();
    localStorage.setItem(storage_pfx + 'batch_delay', $(this).val()); // legacy compatibility
    localStorage.setItem(storage_pfx + 'batch_delay_mode_' + mode, $(this).val());
});

// 페이징 및 필터 변경 이벤트
$(document).on('click', '#page, #gloablSearchPageBtn, a[onclick*="request_search"], button[data-page]', function(e){
    e.preventDefault();
    e.stopImmediatePropagation();
    var targetPage = $(this).data('page') || $(this).text().trim();
    if(targetPage && !isNaN(targetPage)) {
        window.globalRequestSearch(targetPage.toString());
    }
});

$(document).off('click', '.db-page-btn').on('click', '.db-page-btn', function(e){
    e.preventDefault();
    e.stopPropagation();
    var targetPage = $(this).attr('data-page') || $(this).data('page');
    if (targetPage && !isNaN(targetPage)) {
        window.globalRequestSearch(targetPage.toString(), false);
    }
});

$(document).on('change', '#search_site, #search_status, #search_order, #page_size, #search_domain, #search_field', function(e){
    window.globalRequestSearch('1', false);
});

$(document).on('change', '#search_category', function(e){
    var selCat = $(this).val() || 'AV_ALL';
    $('#list_div').attr('data-list-category', selCat);
    var storage_pfx = get_storage_prefix();
    localStorage.setItem(storage_pfx + 'search_category', selCat);
    updateSiteOptionsByCategory(selCat);
    localStorage.setItem(storage_pfx + 'search_site', $('#search_site').val());
    window.globalRequestSearch('1', false);
});

$(document).on('click', '#search, #btn_person_search_submit', function(e) {
    e.preventDefault();
    e.stopPropagation();
    window.globalRequestSearch('1', false);
});

$(document).on('keydown', '#search_word', function(e) {
    if (e.key === 'Enter' || e.keyCode === 13) {
        e.preventDefault();
        e.stopPropagation();
        window.globalRequestSearch('1', false);
    }
});

$(document).on('submit', '#form_search, #form_search_person', function(e) {
    e.preventDefault();
    e.stopPropagation();
    window.globalRequestSearch('1', false);
});

// 검색 조건 리셋 버튼
$(document).on('click', '#reset_btn, #btn_person_search_reset', function(e) {
    e.preventDefault();
    e.stopPropagation();
    $("#search_word").val('');
    $("#search_field").val('all');

    var storage_pfx = get_storage_prefix();
    var current_sub = get_current_module_sub();
    var is_person_page = get_list_context().type === 'person';

    var preserved_page_size = $("#page_size").val() || (is_person_page ? '30' : '10');

    var keysToRemove = [
        storage_pfx + 'search_word',
        storage_pfx + 'search_field',
        storage_pfx + 'current_page',
        storage_pfx + 'search_status',
        storage_pfx + 'search_order',
        storage_pfx + 'search_site',
        storage_pfx + 'search_domain'
    ];
    if ($('#search_category').length > 0) {
        keysToRemove.push(storage_pfx + 'search_category');
        $("#search_category").val('AV_ALL');
        $('#list_div').attr('data-list-category', 'AV_ALL');
        updateSiteOptionsByCategory('AV_ALL', 'all');
    }
    for (var k = 0; k < keysToRemove.length; k++) {
        localStorage.removeItem(keysToRemove[k]);
    }

    $("#search_status").val('all');
    $("#search_order").val('desc');
    $("#page_size").val(preserved_page_size);

    if (!is_person_page) {
        $("#search_site").val('all');
    } else {
        var default_dom = current_sub === 'western' ? 'WESTERN' : (
            current_sub === 'meta_db' ? 'ALL' : 'JAV'
        );
        $("#search_domain").val(default_dom);
    }

    window.globalRequestSearch('1', false);
});

function make_list(data) {
    if (typeof data === 'string') {
        try {
            data = JSON.parse(data);
        } catch (e) {
            data = [];
        }
    }
    if ($('#search_domain').length > 0 || window.location.pathname.indexOf('person_list') !== -1) {
        make_person_list(data);
    } else {
        make_item_list(data);
    }
}

function getListVideoPlayback(jd) {
    if (!jd || typeof jd !== 'object') return null;
    function firstPlayable(entries) {
        if (!Array.isArray(entries)) return null;
        return entries.find(function(ex) {
            return ex && ex.content_type === 'trailer' &&
                typeof ex.content_url === 'string' && ex.content_url.trim();
        }) || null;
    }
    var selected = firstPlayable(jd.extras) || firstPlayable(jd.original && jd.original.extras);
    if (!selected) return null;
    // The server marks the selected preview; saved trailers use preview_* streams too.
    var isPreview = typeof selected.title === 'string' && /^\[Preview\](?:\s|$)/.test(selected.title);
    return {url: selected.content_url.trim(), kind: isPreview ? 'preview' : 'trailer'};
}

function make_item_list(data) {
    current_data = data || [];
    var str = '';
    if (!data || data.length === 0) {
        str += '<div class="row"><div class="col-sm-12 text-center p-4 text-muted">저장된 메타데이터가 없습니다.</div></div>';
    } else {
        for (var i = 0; i < data.length; i++) {
            var row = data[i];
            var jd = row.json_data;
            if (typeof jd === 'string') { try { jd = JSON.parse(jd); } catch(e) { jd = {}; } }
            if (!jd) jd = {};

            var raw_title = row.title || row.originaltitle || jd.title || row.code || '';
            // 개행문자(\n, \r, \t) 및 줄바꿈 태그를 단일 공백으로 치환
            raw_title = raw_title.replace(/<\/?(br|p|div)[^>]*>/gi, ' ').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
            // 제목 끝에 스페이스 없이 붙은 (YYYY) 분리 보정
            raw_title = raw_title.replace(/(?<=[^\s])\((\d{4})\)$/, ' ($1)');

            var year_val = jd.year || (jd.premiered ? jd.premiered.substring(0, 4) : '');
            var year_html = (year_val && year_val != 0 && year_val != 1900 && raw_title.indexOf('(' + year_val + ')') === -1) 
                ? '&nbsp;<span class="text-muted small font-weight-normal">(' + year_val + ')</span>' : '';

            var current_cat = (row.category || get_list_context().category || '').toUpperCase();
            var is_jav = (current_cat === 'JAV_CEN' || current_cat === 'JAV_UNCEN' || current_cat === 'AV_ALL' || sub === 'jav_censored' || sub === 'jav_uncensored' || sub === 'meta_db');
            var actor_html = '';

            if (is_jav && jd.actor && Array.isArray(jd.actor) && jd.actor.length > 0) {
                var actor_items = [];
                var seen_actor_names = new Set();
                for (var a_idx = 0; a_idx < jd.actor.length; a_idx++) {
                    var a_item = jd.actor[a_idx];
                    var a_name = '';
                    var a_target = '';
                    var a_registered = false;
                    if (typeof a_item === 'object' && a_item !== null) {
                        var a_gender = String(a_item.gender || '').trim() || String((a_item.extra_info || {}).gender || '').trim();
                        if (['male', 'm', '남', '남성'].indexOf(a_gender.toLowerCase()) !== -1) continue;
                        a_name = (a_item.name_ko || a_item.name_org || a_item.name || '').trim();
                        a_registered = a_item.is_registered === true && Number(a_item.db_person_id) > 0;
                        a_target = a_registered ? String(a_item.db_person_id) : '';
                    } else if (typeof a_item === 'string') {
                        a_name = a_item.trim();
                        a_target = a_name;
                    }
                    if (a_name && !seen_actor_names.has(a_name)) {
                        seen_actor_names.add(a_name);
                        actor_items.push({ name: a_name, target: a_target, registered: a_registered });
                    }
                }

                if (actor_items.length > 0) {
                    var actor_dom = (current_cat === 'WESTERN') ? 'WESTERN' : 'JAV';
                    var top_items = actor_items.slice(0, 3);
                    var actor_links = [];
                    for (var t_idx = 0; t_idx < top_items.length; t_idx++) {
                        var it = top_items[t_idx];
                        var safe_name = it.name.replace(/[&<>"']/g, function(c) {
                            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
                        });
                        if (it.registered) {
                            actor_links.push('<span class="actor-title-link-clickable text-info font-weight-normal" data-db-person-id="' + it.target + '" data-domain="' + actor_dom + '" style="cursor: pointer;" title="[' + safe_name + '] 인물 정보 열기">' + safe_name + '</span>');
                        } else {
                            actor_links.push('<span class="font-weight-normal" title="인물 DB 미등록" style="cursor: default;">' + safe_name + '</span>');
                        }
                    }
                    var top_actors_html = actor_links.join(', ');
                    if (actor_items.length > 3) {
                        top_actors_html += ' 외';
                    }
                    actor_html = '&nbsp;<span class="text-muted small font-weight-normal">- ' + top_actors_html + '</span>';
                }
            }

            var list_video = getListVideoPlayback(jd);
            var trailer_badge_html = '';
            if (list_video) {
                var safe_title_attr = encodeURIComponent(raw_title);
                var safe_video_url = list_video.url.replace(/[&<>"']/g, function(c) {
                    return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c];
                });
                var video_label = list_video.kind === 'preview' ? '프리뷰' : '트레일러';
                trailer_badge_html = '<span class="badge badge-dark border border-secondary text-info mr-2 btn-play-trailer-modal" data-url="' + safe_video_url + '" data-title="' + safe_title_attr + '" data-video-kind="' + list_video.kind + '" style="cursor: pointer; font-size: 0.9em; padding: 3px 7px;" title="' + video_label + ' 영상 바로 재생">🎬 ' + video_label + ' 재생</span>';
            }

            var item_gallery = [];
            var added_raw_keys = new Set();

            var listImages = buildItemImageGallery(row);
            var list_p_url = listImages.poster, list_pl_url = listImages.landscape;
            if (!list_p_url && !list_pl_url && Array.isArray(jd.thumb)) {
                var p_item = jd.thumb.find(function(t) { return t && t.aspect === 'poster'; });
                var pl_item = jd.thumb.find(function(t) { return t && t.aspect === 'landscape'; });
                list_p_url = p_item && p_item.value || '';
                list_pl_url = pl_item && pl_item.value || '';
            }

            var orig_thumb = (jd.original && jd.original.thumb) ? jd.original.thumb : {};
            var raw_site_p = Array.isArray(orig_thumb.poster) ? (orig_thumb.poster[0] || '') : (orig_thumb.poster || '');
            var raw_site_pl = Array.isArray(orig_thumb.landscape) ? (orig_thumb.landscape[0] || '') : (orig_thumb.landscape || '');
            var site_photo_urls = [];
            if (Array.isArray(orig_thumb.poster)) site_photo_urls = site_photo_urls.concat(orig_thumb.poster);
            if (Array.isArray(orig_thumb.landscape)) site_photo_urls = site_photo_urls.concat(orig_thumb.landscape);
            [
                jd.photo_urls,
                jd.site_img_urls,
                jd.extra_info && jd.extra_info.photo_urls,
                jd.extra_info && jd.extra_info.site_img_urls,
                jd.original && jd.original.photo_urls,
                jd.original && jd.original.site_img_urls
            ].forEach(function(photo_list) {
                if (!Array.isArray(photo_list)) return;
                photo_list.forEach(function(photo_url) {
                    if (typeof photo_url === 'string' && photo_url.trim()) {
                        site_photo_urls.push(photo_url.trim());
                    }
                });
            });

            if (list_p_url) {
                var cleanKeyP = getCleanSourceUrl(list_p_url);
                var isLocalP = isLocalServerMediaUrl(list_p_url);
                var isGdriveP = list_p_url.indexOf('drive.google.com') !== -1;
                if (cleanKeyP && !added_raw_keys.has(cleanKeyP)) {
                    item_gallery.push({
                        url: itemImageDisplayUrl(getDisplayMediaUrl(list_p_url, row.site, null, row.category)),
                        type: isGdriveP ? 'Poster (GDrive)' : (isLocalP ? 'Poster' : 'Poster (Site)'),
                        is_final: isLocalP || isGdriveP
                    });
                    added_raw_keys.add(cleanKeyP);
                }
            }

            if (list_pl_url) {
                var cleanKeyPl = getCleanSourceUrl(list_pl_url);
                var isLocalPl = isLocalServerMediaUrl(list_pl_url);
                var isGdrivePl = list_pl_url.indexOf('drive.google.com') !== -1;
                if (cleanKeyPl && !added_raw_keys.has(cleanKeyPl)) {
                    item_gallery.push({
                        url: itemImageDisplayUrl(getDisplayMediaUrl(list_pl_url, row.site, null, row.category)),
                        type: isGdrivePl ? 'Landscape (GDrive)' : (isLocalPl ? 'Landscape' : 'Landscape (Site)'),
                        is_final: isLocalPl || isGdrivePl
                    });
                    added_raw_keys.add(cleanKeyPl);
                }
            }

            var localFanarts = listImages.media.filter(function(m) {
                return m && m.media_type === 'fanart' && m.url;
            }).map(function(m) { return m.url; }).concat(Array.isArray(jd.fanart) ? jd.fanart : []);
            localFanarts.forEach(function(fa_url, fa_i){
                if (!fa_url) return;
                var cleanKeyFa = getCleanSourceUrl(fa_url);
                var isLocalFa = isLocalServerMediaUrl(fa_url);
                var isGdriveFa = fa_url.indexOf('drive.google.com') !== -1 || fa_url.indexOf('googleusercontent.com') !== -1;
                if (cleanKeyFa && !added_raw_keys.has(cleanKeyFa)) {
                    var typeLabel = isGdriveFa ? ('Art (GDrive) #' + (fa_i + 1)) : (isLocalFa ? ('Local Art #' + (fa_i + 1)) : ('Art #' + (fa_i + 1)));
                    item_gallery.push({
                        url: itemImageDisplayUrl(getDisplayMediaUrl(fa_url, row.site, null, row.category)),
                        type: typeLabel,
                        is_final: isLocalFa || isGdriveFa
                    });
                    added_raw_keys.add(cleanKeyFa);
                }
            });

            if (raw_site_p) {
                var cleanSiteP = getCleanSourceUrl(raw_site_p);
                if (cleanSiteP && !added_raw_keys.has(cleanSiteP) && !isLocalServerMediaUrl(cleanSiteP)) {
                    item_gallery.push({
                        url: itemImageDisplayUrl(getDisplayMediaUrl(raw_site_p, row.site, null, row.category)),
                        type: 'Poster (Site)',
                        is_final: false
                    });
                    added_raw_keys.add(cleanSiteP);
                }
            }

            if (raw_site_pl) {
                var cleanSitePl = getCleanSourceUrl(raw_site_pl);
                if (cleanSitePl && !added_raw_keys.has(cleanSitePl) && !isLocalServerMediaUrl(cleanSitePl)) {
                    item_gallery.push({
                        url: itemImageDisplayUrl(getDisplayMediaUrl(raw_site_pl, row.site, null, row.category)),
                        type: 'Landscape (Site)',
                        is_final: false
                    });
                    added_raw_keys.add(cleanSitePl);
                }
            }

            site_photo_urls.forEach(function(photo_url, photo_idx) {
                var cleanSitePhoto = getCleanSourceUrl(photo_url);
                if (cleanSitePhoto && !added_raw_keys.has(cleanSitePhoto) && !isLocalServerMediaUrl(photo_url)) {
                    item_gallery.push({
                        url: itemImageDisplayUrl(getDisplayMediaUrl(photo_url, row.site, null, row.category)),
                        type: 'Site Photo #' + (photo_idx + 1),
                        is_final: false
                    });
                    added_raw_keys.add(cleanSitePhoto);
                }
            });

            var origFanarts = (jd.original && Array.isArray(jd.original.fanart)) ? jd.original.fanart : [];
            origFanarts.forEach(function(ofa_url, ofa_i){
                if (!ofa_url) return;
                var cleanSiteOfa = getCleanSourceUrl(ofa_url);
                if (cleanSiteOfa && !added_raw_keys.has(cleanSiteOfa) && !isLocalServerMediaUrl(cleanSiteOfa)) {
                    item_gallery.push({
                        url: itemImageDisplayUrl(getDisplayMediaUrl(ofa_url, row.site, null, row.category)),
                        type: 'Site Art #' + (ofa_i + 1),
                        is_final: false
                    });
                    added_raw_keys.add(cleanSiteOfa);
                }
            });

            var gallery_attr = encodeURIComponent(JSON.stringify(item_gallery));

            var img_html = '';
            var listImageUrl = itemImageDisplayUrl(getDisplayMediaUrl(list_p_url || list_pl_url || row.poster_url || jd.landscape_url || '', row.site, null, row.category));
            if (listImageUrl) {
                img_html = '<img src="' + listImageUrl + '" class="enlarge-img shadow-sm" loading="lazy" data-gallery="' + gallery_attr + '" data-src="' + listImageUrl + '" title="클릭하여 갤러리 크게 보기">';
            } else {
                img_html = '<div class="d-flex align-items-center justify-content-center rounded text-muted no-image-box w-100">No Image</div>';
            }

            var plot_text = jd.plot || "줄거리 정보가 없습니다.";
            if (plot_text.length > 320) plot_text = plot_text.substring(0, 320) + "...";

            var chk_html = '<div class="mr-2 d-flex align-items-center justify-content-center" style="flex-shrink: 0; min-width: 26px;">' +
                           '  <input type="checkbox" class="meta-item-chk" value="' + (row.code || '') + '" data-ui-code="' + (row.ui_code || row.code || '') + '" data-category="' + (row.category || '') + '" style="cursor: pointer; transform: scale(1.4);" title="항목 선택">' +
                           '</div>';

            str += '<div class="row align-items-start py-3 px-1" style="border-bottom: 1px solid rgba(128, 128, 128, 0.15);">';
            str += '<div class="col-sm-2 d-flex align-items-center justify-content-start pl-2 pr-1">' + chk_html + '<div class="flex-grow-1 text-center overflow-hidden">' + img_html + '</div></div>';
            
            str += '<div class="col-sm-8 pl-1 pr-2">';
            str += '  <div style="line-height: 1.4;">';
            str += '    <div class="mb-1" style="word-break: break-word;">';
            str += '      <strong class="text-primary item-title-clickable font-weight-bold mr-1" data-idx="' + i + '" style="font-size: 1.05em; cursor: pointer;" title="클릭하여 메타데이터 편집">' + raw_title + '</strong>' + year_html + actor_html;
            str += '    </div>';
            str += '    <div class="d-flex align-items-center flex-wrap text-muted mb-2" style="font-size: 0.82em;">';
            str += '      <span class="badge badge-info mr-2 badge-copy-code" data-code="' + (row.code || '') + '" style="cursor: pointer;" title="클릭하여 코드 복사">' + (row.code || '') + '</span>';
            str += '      <span class="badge badge-secondary mr-2">' + (row.site || '').toUpperCase() + '</span>';
            str += trailer_badge_html;
            str += '      <span>생성: ' + (row.created_time || '') + '</span>';
            if (row.updated_time && row.updated_time !== row.created_time) {
                str += '   <span class="ml-3 text-info">갱신: ' + row.updated_time + '</span>';
            }
            str += '    </div>';
            str += '    <div class="text-muted" style="font-size: 0.9em; line-height: 1.45; word-break: break-word;">' + plot_text + '</div>';
            str += '  </div>';
            str += '</div>';

            str += '<div class="col-sm-2 pl-1 pr-2">';
            str += '  <div class="d-flex flex-column align-items-center justify-content-start pt-1 w-100" style="max-width: 120px; margin: 0 auto;">';

            str += '    <div class="dropdown mb-2 w-100">';
            str += '      <button class="btn btn-sm btn-outline-primary btn-block custom-dropdown-toggle font-weight-bold py-1 px-1" type="button" style="font-size: 0.82rem;">';
            str += '        미디어 관리';
            str += '      </button>';
            str += '      <div class="dropdown-menu dropdown-menu-right shadow">';
            str += '        <a class="dropdown-item btn_crop_modal" href="#" data-idx="' + i + '" data-category="' + (row.category || '') + '">✏️ 포스터 크롭 에디터</a>';
            str += '        <a class="dropdown-item btn_refresh_image_only text-primary font-weight-bold" href="#" title="사이트 검색 없이 개인 저장소와 DB를 대조하고 잘못된 미디어 등록도 보정합니다. 원격 파일 변경 없음" data-media-action="reuse" data-code="' + row.code + '" data-category="' + (row.category || '') + '">🔄 이미지/미디어 동기화</a>';
            str += '        <a class="dropdown-item btn_refresh_image_only text-warning font-weight-bold" href="#" title="사이트를 재조회해 일반 이미지·공식 영상을 재처리합니다. 사용자 이미지와 기존 프리뷰 보호" data-media-action="replace" data-code="' + row.code + '" data-category="' + (row.category || '') + '">🔁 이미지/미디어 재처리</a>';
            str += '      </div>';
            str += '    </div>';

            str += '    <button class="btn btn-sm btn-outline-info btn-block btn_edit_db mb-2 font-weight-bold py-1 px-1" type="button" data-idx="' + i + '" data-category="' + (row.category || '') + '" style="font-size: 0.82rem;">DB 편집</button>';

            str += '    <div class="dropdown mb-2 w-100">';
            str += '      <button class="btn btn-sm btn-outline-success btn-block custom-dropdown-toggle font-weight-bold py-1 px-1" type="button" style="font-size: 0.82rem;">';
            str += '        메타 갱신';
            str += '      </button>';
            str += '      <div class="dropdown-menu dropdown-menu-right shadow">';
            str += '        <a class="dropdown-item btn_refresh_in_place font-weight-bold" href="#" data-code="' + row.code + '" data-category="' + (row.category || '') + '">📌 현재 사이트 갱신</a>';
            if ((row.category || get_list_context().category) !== 'JAV_UNCEN') {
                str += '        <a class="dropdown-item btn_refresh_auto_search text-success font-weight-bold" href="#" data-code="' + row.code + '" data-category="' + (row.category || '') + '">🔍 전체 사이트 재검색</a>';
            }
            str += '      </div>';
            str += '    </div>';

            str += '    <button class="btn btn-sm btn-outline-danger btn-block btn_delete_db font-weight-bold py-1 px-1" data-code="' + row.code + '" data-category="' + (row.category || '') + '" style="font-size: 0.82rem;">데이터 삭제</button>';
            str += '  </div>';
            str += '</div>';

            str += '</div>';
        }
    }
    var listEl = document.getElementById("list_div");
    if (listEl) listEl.innerHTML = str;

    $('#check_all_meta').prop('checked', false);
}

function make_person_list(data) {
    if (typeof data === 'string') {
        try {
            data = JSON.parse(data);
        } catch (e) {
            data = [];
        }
    }
    if (!Array.isArray(data)) {
        data = [];
    }

    current_person_data = data;
    var str = '';
    var valid_count = 0;

    var no_photo_svg = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMTAiIGhlaWdodD0iMTQ1Ij48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSIjMTYxODFiIi8+PHRleHQgeD0iNTAlIiB5PSI1MCUiIGZpbGw9IiM2Yzc1N2QiIGZvbnQtc2l6ZT0iMTIiIGZvbnQtZmFtaWx5PSJzYW5zLXNlcmlmIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIiBkeT0iLjNlbSI+Tm8gUGhvdG88L3RleHQ+PC9zdmc+';

    if (current_person_data.length === 0) {
        str = '<div class="col-12 text-center p-5 text-muted">등록된 인물 데이터가 없습니다.</div>';
    } else {
        for (var i = 0; i < current_person_data.length; i++) {
            var p = current_person_data[i];
            if (!p || typeof p !== 'object' || Array.isArray(p)) {
                continue;
            }
            var looks_like_person = ('name_org' in p) || ('name_ko' in p) || ('name_en' in p) || ('name' in p) || ('person_idx' in p) || ('aliases' in p) || ('other_names' in p);
            if (!looks_like_person) {
                continue;
            }
            
            var p_gallery = buildPersonImageGallery(p).images;

            var active_thumb_url = p.thumb_url || p.thumb || '';
            if (active_thumb_url && isLocalServerMediaUrl(active_thumb_url)) {
                active_thumb_url = active_thumb_url + (active_thumb_url.indexOf('?') === -1 ? '?' : '&') + '_t=' + Date.now();
            }

            var p_gallery_attr = encodeURIComponent(JSON.stringify(p_gallery));

            var img_tag = active_thumb_url 
                ? '<img src="' + active_thumb_url + '" class="enlarge-person-photo shadow-sm" data-gallery="' + p_gallery_attr + '" data-src="' + active_thumb_url + '" style="width: 110px; height: 145px; object-fit: cover; cursor: zoom-in;" title="클릭하여 갤러리 크게 보기" onerror="this.onerror=null; this.src=\'' + no_photo_svg + '\';">' 
                : '<div class="d-flex align-items-center justify-content-center text-muted small" style="width: 110px; height: 145px; background: #16181b;">No Photo</div>';

            var name_org = (p.name_org || p.name || '').trim();
            var name_ko = (p.name_ko || '').trim();
            var name_en = (p.name_en || '').trim();

            var title_name = name_ko || name_org || name_en || '이름 없음';
            var show_orig = (name_org && name_org.toLowerCase() !== title_name.toLowerCase()) ? name_org : '';
            var show_en = (name_en && name_en.toLowerCase() !== title_name.toLowerCase() && name_en.toLowerCase() !== show_orig.toLowerCase()) ? name_en : '';
            var display_id = p.person_idx || '';

            var extra_d = p.extra_info || {};
            if (typeof extra_d === 'string') { try { extra_d = JSON.parse(extra_d); } catch(e){} }
            var sub_count = (p.merged_count && p.merged_count > 1) ? p.merged_count : (
                (extra_d.merged_sub_actors && Array.isArray(extra_d.merged_sub_actors)) ? extra_d.merged_sub_actors.length : (
                    (extra_d.alt_actor_indices && Array.isArray(extra_d.alt_actor_indices)) ? extra_d.alt_actor_indices.length : 0
                )
            );
            var merged_badge = (sub_count > 1) ? (' <span class="badge badge-primary font-weight-bold" style="font-size: 0.72em;" title="' + sub_count + '개 ID 통합됨">통합 (' + sub_count + ')</span>') : '';

            // 소장작품 수 및 신체 스펙 뱃지 생성 (코드 뒤쪽 배치용)
            var works_count_val = (p.works_count !== undefined && p.works_count !== null) ? p.works_count : (
                p.works ? Object.keys(p.works).reduce(function(acc, k){ return acc + (Array.isArray(p.works[k]) ? p.works[k].length : 0); }, 0) : 0
            );
            var works_badge = (works_count_val > 0) ? ('<span class="badge badge-success font-weight-normal mr-1 mb-1" style="font-size: 0.75em;" title="소장 출연작 ' + works_count_val + '편">소장 ' + works_count_val + '편</span>') : '';

            var spec_text = '';
            if (p.height && parseInt(p.height, 10) > 0) spec_text += p.height + 'cm';
            if (p.cup_size) {
                var clean_cup = String(p.cup_size).trim();
                if (spec_text) spec_text += ' ';
                spec_text += clean_cup + (clean_cup.endsWith('컵') ? '' : '컵');
            }
            var spec_badge = spec_text ? ('<span class="badge badge-dark border border-secondary font-weight-normal mr-1 mb-1" style="font-size: 0.75em;">' + spec_text + '</span>') : '';

            str += '<div class="col-lg-4 col-md-6 mb-3">';
            str += '  <div class="card h-100 border border-secondary shadow-sm overflow-hidden" style="background: #23272d; border-radius: 6px;">';
            str += '    <div class="d-flex h-100">';
            str += '      <div class="flex-shrink-0" style="width: 110px; height: 145px; background: #16181b;">' + img_tag + '</div>';
            str += '      <div class="p-2 d-flex flex-column justify-content-between flex-grow-1" style="min-width: 0;">';
            str += '        <div style="line-height: 1.35;">';
            str += '          <div class="mb-1"><strong class="text-info text-truncate font-weight-bold person-name-clickable" data-idx="' + i + '" style="font-size: 1.1em; cursor: pointer;" title="클릭하여 인물 정보 수정">' + title_name + '</strong>' + merged_badge + '</div>';
            if (show_orig) {
                str += '          <div class="text-white text-truncate font-weight-normal" style="font-size: 0.92em;" title="' + show_orig + '">' + show_orig + '</div>';
            }
            if (show_en) {
                str += '          <div class="text-muted text-truncate" style="font-size: 0.88em;" title="' + show_en + '">' + show_en + '</div>';
            }

            // 식별코드 바로 뒤쪽으로 소장 편수 및 신체 스펙 뱃지 나란히 배치
            str += '          <div class="mt-1 d-flex align-items-center flex-wrap">';
            if (display_id) {
                str += '            <span class="badge badge-secondary badge-copy-code mr-1 mb-1 text-wrap" data-code="' + display_id + '" style="cursor: pointer; font-size: 0.78em;" title="클릭하여 식별코드 복사">' + display_id + '</span>';
            }
            str += works_badge;
            str += spec_badge;
            str += '          </div>';
            str += '        </div>';

            // 하단 라인은 도메인 뱃지와 수정/삭제 버튼만 배치하여 1줄 레이아웃 유지
            str += '        <div class="d-flex justify-content-between align-items-center mt-2 pt-1">';
            str += '          <span class="badge badge-secondary font-weight-normal" style="font-size: 0.75em;">' + (p.domain || 'JAV') + '</span>';
            str += '          <div class="text-nowrap">';
            str += '            <button class="btn btn-sm btn-outline-info py-0 px-2 mr-1 btn_edit_person" data-idx="' + i + '">수정</button>';
            str += '            <button class="btn btn-sm btn-outline-danger py-0 px-2 btn_delete_person" data-id="' + p.id + '">삭제</button>';
            str += '          </div>';
            str += '        </div>';

            str += '      </div>';
            str += '    </div>';
            str += '  </div>';
            str += '</div>';
            valid_count += 1;
        }
    }
    if (valid_count === 0) {
        str = '<div class="col-12 text-center p-5 text-muted">등록된 인물 데이터가 없습니다.</div>';
    }
    var listEl = document.getElementById("list_div");
    if (listEl) listEl.innerHTML = str;
}

// 통합 단일 모달 로더 및 렌더러
// The list lightbox and person editor share source labels, assets and primary ordering.
function buildPersonImageGallery(p, mediaPayload) {
    var media = mediaPayload || p.media_src || {};
    if (typeof media === 'string') { try { media = JSON.parse(media); } catch (err) { media = {}; } }
    var official_media = media.official || media;
    var custom_media = media.custom || {};
    var dom = (p.domain || 'JAV').toUpperCase();
    var google_val = dom === 'JAV' ? (official_media.google_fileid || '').trim() : '';
    var cached_local_val = (official_media.cached_local_img_path || '').trim();
    var cached_google_val = (official_media.official_cached_google_fileid || (!media.official ? media.user_google_fileid : '') || p.official_cached_gdrive_fileid || '').trim();
    var custom_local_val = (custom_media.local_img_path || '').trim();
    var custom_local_url = custom_local_val ? formatActorLocalUrl(custom_local_val, dom) : '';
    var user_google_val = String(Object.prototype.hasOwnProperty.call(custom_media, 'custom_user_google_fileid')
        ? custom_media.custom_user_google_fileid || '' : (media.custom_user_google_fileid || p.custom_gdrive_fileid || '')).trim();
    var customGdriveThumbUrl = user_google_val ? 'https://drive.google.com/thumbnail?id=' + user_google_val + '&sz=s0' : '';
    var site_val = (official_media.site_img_url || '').trim();
    var raw_site_photos = p.photo_urls && p.photo_urls.length > 0 ? p.photo_urls : (official_media.site_img_urls || []);
    var site_photos = Array.isArray(raw_site_photos) ? raw_site_photos.filter(function(url) {
        return url && typeof url === 'string' && url.trim().startsWith('http') && !isLocalServerMediaUrl(url);
    }) : [];
    if (site_val && site_val.startsWith('http') && !isLocalServerMediaUrl(site_val) && site_photos.indexOf(site_val) === -1) site_photos.unshift(site_val);
    var is_invalid = function(val) {
        if (!val) return true;
        var low = val.toLowerCase();
        return low === 'null' || low === 'none' || low === '403' || low === '404' || low === 'deprecated' || low === 'unavailable';
    };

    var sources_map = {};
    if (dom === 'JAV' && !is_invalid(google_val)) {
        sources_map['google_fileid'] = {url: 'https://drive.google.com/thumbnail?id=' + google_val + '&sz=s0', type: 'GDS', is_final: true};
    }
    if (!is_invalid(cached_local_val)) {
        sources_map['cached_local_img_path'] = {url: formatActorLocalUrl(cached_local_val, dom), type: 'CACHE SERVER', is_final: true};
    }
    if (!is_invalid(cached_google_val)) {
        sources_map['official_cached_google_fileid'] = {url: 'https://drive.google.com/thumbnail?id=' + cached_google_val + '&sz=s0', type: 'CACHE GDRIVE', is_final: true};
    }
    if (!is_invalid(custom_local_val)) {
        sources_map['custom_local_img_path'] = {url: custom_local_url, type: 'USER SERVER', is_final: true};
    }
    if (!is_invalid(user_google_val)) {
        sources_map['custom_user_google_fileid'] = {url: customGdriveThumbUrl, type: 'USER GDRIVE', is_final: true};
    }

    if (site_photos.length > 0) {
        var type_name = (dom === 'WESTERN' ? 'SITE' : (dom === 'GENERAL' ? 'WEB' : 'AVDBS'));
        site_photos.forEach(function(s_url, s_idx){
            if (!is_invalid(s_url) && s_url.startsWith('http')) {
                var label_str = site_photos.length > 1 ? (type_name + ' #' + (s_idx + 1)) : type_name;
                sources_map['site_img_url_' + s_idx] = { url: s_url, type: label_str, key_type: 'site_img_url', is_final: false };
            }
        });
    }

    var active_primary_source_key = null;
    var current_thumb = (p.thumb_url || p.thumb || '').trim();
    var currentMatch = current_thumb.match(/[?&]id=([^&]+)/);
    Object.keys(sources_map).some(function(key) {
        var sourceUrl = sources_map[key].url || '';
        var sourceMatch = sourceUrl.match(/[?&]id=([^&]+)/);
        if (current_thumb === sourceUrl || (currentMatch && sourceMatch && currentMatch[1] === sourceMatch[1])) {
            active_primary_source_key = key;
            return true;
        }
        return false;
    });
    if (!active_primary_source_key && current_thumb.startsWith('http')) {
        sources_map['active_thumb'] = {url: current_thumb, type: 'ACTIVE', is_final: true};
        active_primary_source_key = 'active_thumb';
    }
    if (!active_primary_source_key) active_primary_source_key = Object.keys(sources_map)[0];

    var preview_images = [];
    if (active_primary_source_key && sources_map[active_primary_source_key]) {
        preview_images.push(sources_map[active_primary_source_key]);
    }
    Object.keys(sources_map).forEach(function(k) {
        if (k !== active_primary_source_key) {
            preview_images.push(sources_map[k]);
        }
    });

    return {sources: sources_map, primaryKey: active_primary_source_key, images: preview_images};
}

// Person works: preserve registered identity; detailed aliases are display-only.
function preparePersonWorks(p) {
    var raw = p.works || {}, detailed = p.works_detailed || {};
    var categories = Array.from(new Set(Object.keys(raw).concat(Object.keys(detailed)))).sort();
    var entries = [];
    function text(value) { return value == null ? '' : String(value); }
    categories.forEach(function(category) {
        var details = Array.isArray(detailed[category]) ? detailed[category] : [];
        var list = Array.isArray(raw[category]) ? raw[category] : details;
        var byCode = new Map();
        details.forEach(function(item) {
            if (item && typeof item === 'object' && item.code) byCode.set(text(item.code), item);
        });
        list.forEach(function(item) {
            var object = item && typeof item === 'object' ? item : null;
            var code = text(object ? object.code : item);
            // Only an exact code match may enrich a registered item. Never zip aliases by position.
            var info = byCode.get(code) || {};
            var upper = category.trim().toUpperCase();
            var normalized = {WEST: 'WESTERN', CENSORED: 'JAV_CEN', UNCENSORED: 'JAV_UNCEN'}[upper] || upper;
            entries.push({code: code, category: category, normalized: normalized,
                title: text(info.title || (object && object.title)),
                year: text(info.year || (object && object.year))});
        });
    });
    function compare(a, b) {
        var keysA = [a.normalized, a.title, a.code, a.category];
        var keysB = [b.normalized, b.title, b.code, b.category];
        for (var i = 0; i < keysA.length; i++) {
            var order = keysA[i].localeCompare(keysB[i], 'ko') || (keysA[i] < keysB[i] ? -1 : keysA[i] > keysB[i] ? 1 : 0);
            if (order) return order;
        }
        return 0;
    }
    entries.sort(compare);
    return {items: entries, total: entries.length};
}

function renderPersonWorks(p, $modal) {
    var prepared = preparePersonWorks(p);
    var $container = $modal.find('#p_modal_works_container').empty();
    prepared.items.forEach(function(entry) {
        var title = (entry.title || '(제목 정보 없음)') + (entry.year && entry.year !== '1900' ? ' (' + entry.year + ')' : '');
        var label = '[' + entry.normalized + '] ' + title;
        var $row = $('<div class="badge badge-dark mb-1 p-1 border border-secondary d-flex align-items-center w-100 text-left person-work-row">')
            .attr('data-code', entry.code).attr('data-cat', entry.category).attr('title', label + '\n(클릭하여 작품 메타 편집창 열기)');
        if (entry.code) $row.addClass('work-badge-clickable');
        $row.append($('<span class="badge badge-info mr-1">').text('[' + entry.normalized + ']'));
        var $title = $('<span class="text-truncate font-weight-normal flex-grow-1 work-badge-title">')
            .addClass(entry.title ? 'text-light' : 'text-muted').text(title);
        $row.append($title);
        $container.append($row);
    });
    $modal.find('#p_modal_works_count').text(prepared.total + '건')
        .attr('title', '등록된 소장 출연작 항목 수입니다.');
    if (!prepared.total) $container.append($('<span class="text-muted small py-1">').text('등록된 소장 출연작이 없습니다. (작품 메타데이터 등록 시 자동 연계)'));
    return prepared.total;
}

function renderPersonModalContent(p, $modal) {
    if (!p) return;
    $modal = $modal || $('#personEditModal');
    $modal.data('person_data', p);

    var media = p.media_src || {};
    var extra = p.extra_info || {};

    if (typeof extra === 'string') { try { extra = JSON.parse(extra); } catch (e) { extra = {}; } }
    if (typeof media === 'string') { try { media = JSON.parse(media); } catch (e) { media = {}; } }

    $modal.find('#p_edit_id').val(p.id || '');
    $modal.find('#p_edit_domain').val(p.domain || 'JAV');
    var current_gender = String(p.gender || (extra && extra.gender) || 'female').toLowerCase().trim();
    if (current_gender === 'm' || current_gender === '남' || current_gender === '남성') current_gender = 'male';
    else if (current_gender === 'f' || current_gender === '여' || current_gender === '여성') current_gender = 'female';
    $modal.find('#p_edit_gender').val(current_gender || 'female');

    $modal.find('#p_edit_idx').val(p.person_idx || '');
    $modal.find('#p_edit_name_org').val(p.name_org || p.name || '');
    $modal.find('#p_edit_name_ko').val(p.name_ko || '');
    $modal.find('#p_edit_name_en').val(p.name_en || '');
    $modal.find('#p_edit_aliases').val((p.aliases && p.aliases.length > 0) ? p.aliases.join(', ') : (p.other_names || ''));
    $modal.find('#p_edit_thumb').val(p.thumb_url || p.thumb || '');
    $modal.find('#p_edit_selected_primary_url').val('');

    $modal.find('#p_edit_birth').val(p.birth_date || (extra && extra.birth) || '');
    var display_height = (p.height && parseInt(p.height, 10) > 0) ? String(p.height) : (
        (extra && extra.height && parseInt(extra.height, 10) > 0) ? String(extra.height) : ''
    );
    $modal.find('#p_edit_height').val(display_height);
    $modal.find('#p_edit_agency').val(p.agency || (extra && extra.agency) || '');
    $modal.find('#p_edit_blood').val(p.blood_type || (extra && extra.blood) || '');
    $modal.find('#p_edit_hobby').val((extra && (extra.hobby || extra.specialty)) || '');

    $modal.find('#p_edit_body_size').val(p.body_size || (extra && extra.body_size) || '');
    $modal.find('#p_edit_bra_size').val(p.cup_size || (extra && (extra.bra_size || extra.cup_size)) || '');
    $modal.find('#p_edit_debut').val(p.debut_date || (extra && extra.debut) || '');

    var official_media = media.official || media;
    var custom_media = media.custom || {};
    var dom = (p.domain || 'JAV').toUpperCase();
    $modal.find('#btn_person_refresh_site').toggle(dom !== 'JAV');
    var local_val = dom === 'JAV' ? (official_media.local_img_path || '').trim() : '';
    var cached_local_val = (official_media.cached_local_img_path || '').trim();
    var google_val = dom === 'JAV' ? (official_media.google_fileid || '').trim() : '';
    var cached_google_val = (official_media.official_cached_google_fileid || (!media.official ? media.user_google_fileid : '') || p.official_cached_gdrive_fileid || '').trim();
    var site_val = (official_media.site_img_url || '').trim();

    var user_google_val = String(Object.prototype.hasOwnProperty.call(custom_media, 'custom_user_google_fileid')
        ? custom_media.custom_user_google_fileid || ''
        : (media.custom_user_google_fileid || p.custom_gdrive_fileid || '')).trim();
    $modal.find('#p_gds_image_fields').toggle(dom === 'JAV');
    $modal.find('#p_edit_local_img_path').val(local_val);
    $modal.find('#p_edit_google_fileid').val(google_val);
    $modal.find('#p_edit_gdrive_thumb_url').val(google_val ? 'https://drive.google.com/thumbnail?id=' + google_val + '&sz=s0' : '');
    var custom_local_val = (custom_media.local_img_path || '').trim();
    var custom_local_url = custom_local_val ? formatActorLocalUrl(custom_local_val, dom) : '';
    var customGdriveThumbUrl = user_google_val ? 'https://drive.google.com/thumbnail?id=' + user_google_val + '&sz=s0' : '';
    // Keep official and custom assets separate; choose a complete pair per storage.
    $modal.find('#p_edit_custom_user_google_fileid').val(user_google_val).data('managed-google-fileid', false);
    var officialRemotePath = (official_media.remote_img_path || '').trim();
    var customRemotePath = (custom_media.remote_img_path || '').trim();
    var usesCustomLocal = !!custom_local_val;
    var usesCustomRemote = !!(customRemotePath || user_google_val);
    $modal.find('#p_edit_storage_local_path').val(usesCustomLocal ? custom_local_val : cached_local_val);
    $modal.find('#p_edit_official_local_url').val(usesCustomLocal ? custom_local_url :
        (cached_local_val ? formatActorLocalUrl(cached_local_val, dom) : ''));
    $modal.find('#p_edit_storage_remote_path').val(usesCustomRemote ? customRemotePath : officialRemotePath);
    $modal.find('#p_edit_official_gdrive_url').val(usesCustomRemote ? customGdriveThumbUrl :
        (cached_google_val ? 'https://drive.google.com/thumbnail?id=' + cached_google_val + '&sz=s0' : ''));
    $modal.find('#lbl_p_local_path').text('파일 상대 경로 (로컬)' + (usesCustomLocal ? ' · 사용자 이미지' : ''));
    $modal.find('#lbl_p_official_local_url').text('이미지 서버 URL' + (usesCustomLocal ? ' · 사용자 이미지' : ''));
    $modal.find('#lbl_p_remote_path').text('파일 상대 경로 (구글 드라이브)' + (usesCustomRemote ? ' · 사용자 이미지' : ''));
    $modal.find('#lbl_p_official_gdrive_url').text('구글 드라이브 썸네일 URL' + (usesCustomRemote ? ' · 사용자 이미지' : ''));

    var raw_site_photos = (p.photo_urls && p.photo_urls.length > 0) ? p.photo_urls : (official_media.site_img_urls || []);
    var site_photos = Array.isArray(raw_site_photos) ? raw_site_photos.filter(function(u){
        return u && typeof u === 'string' && u.trim().startsWith('http') && !isLocalServerMediaUrl(u);
    }) : [];

    if (site_val && site_val.startsWith('http') && !isLocalServerMediaUrl(site_val) && site_photos.indexOf(site_val) === -1) {
        site_photos.unshift(site_val);
    }
    $modal.find('#p_edit_site_img_urls').val(site_photos.join('\n'));

    var info_url_val = (p.info_url || (extra && extra.info_url) || '').trim();
    $modal.find('#p_edit_info_url').val(info_url_val);

    if (dom === 'JAV' || dom === 'WESTERN') {
        $modal.find('#p_edit_av_spec_div').show();
    } else {
        $modal.find('#p_edit_av_spec_div').hide();
    }

    var person_gallery = buildPersonImageGallery(p, media);
    var sources_map = person_gallery.sources;
    var active_primary_source_key = person_gallery.primaryKey;
    var preview_images = person_gallery.images;

    $modal.find('.badge-primary-source').remove();
    var primaryLabel = {local_img_path: 'lbl_p_edit_local_path', google_fileid: 'lbl_p_gds_thumb_url',
        cached_local_img_path: usesCustomLocal ? null : 'lbl_p_official_local_url',
        official_cached_google_fileid: usesCustomRemote ? null : 'lbl_p_official_gdrive_url',
        custom_local_img_path: usesCustomLocal ? 'lbl_p_official_local_url' : null,
        custom_user_google_fileid: usesCustomRemote ? 'lbl_p_official_gdrive_url' : null}[active_primary_source_key];
    if (!primaryLabel && String(active_primary_source_key || '').indexOf('site_img_url_') === 0) primaryLabel = 'lbl_p_edit_site_url';
    if (primaryLabel) $modal.find('#' + primaryLabel).append(' <span class="badge badge-success badge-primary-source">대표</span>');


    $modal.data('p_preview_images', preview_images);
    $modal.data('p_preview_idx', 0);
    update_p_modal_image_preview($modal);

    var mergedSubList = (p.merged_details && Array.isArray(p.merged_details) && p.merged_details.length > 0) ? p.merged_details : (
        (extra && extra.merged_sub_actors && Array.isArray(extra.merged_sub_actors)) ? extra.merged_sub_actors : []
    );
    if (mergedSubList.length === 0 && p.alt_indices && Array.isArray(p.alt_indices) && p.alt_indices.length > 1) {
        mergedSubList = p.alt_indices.map(function(altId){
            return { actor_id: altId, name_org: p.name_org || '', name_ko: p.name_ko || '', site_img_url: p.thumb || '', info_url: p.info_url || '' };
        });
    } else if (mergedSubList.length === 0 && extra && extra.alt_actor_indices && Array.isArray(extra.alt_actor_indices) && extra.alt_actor_indices.length > 1) {
        mergedSubList = extra.alt_actor_indices.map(function(altId){
            return { actor_id: altId, name_org: p.name_org || '', name_ko: p.name_ko || '', site_img_url: p.thumb || '', info_url: '' };
        });
    }

    var $subWrapper = $modal.find('#p_merged_sub_actors_wrapper');
    var currentMasterIdx = (p.person_idx || '').trim();

    if (mergedSubList.length > 1) {
        $subWrapper.show();
        $modal.find('#p_merged_sub_count_text').text('총 ' + mergedSubList.length + '개 ID 병합됨');

        var badgesHtml = '';
        var tableHtml = '';

        for (var s = 0; s < mergedSubList.length; s++) {
            var subItem = mergedSubList[s];
            var sId = subItem.actor_id || '-';
            var isMaster = (sId === currentMasterIdx);
            var badgeClass = isMaster ? 'badge-primary font-weight-bold shadow-sm' : 'badge-secondary';

            badgesHtml += '<span class="badge ' + badgeClass + ' mr-1 mb-1 p-1" style="font-size: 0.78rem;">' + sId + (isMaster ? ' [대표]' : '') + '</span>';

            var subImgSrc = subItem.site_img_url || '';
            var subImgTag = subImgSrc ? ('<img src="' + subImgSrc + '" style="width: 32px; height: 32px; object-fit: cover; border-radius: 3px;">') : '<span class="text-muted">-</span>';
            var subNameOrg = subItem.name_org || '-';
            var subNameKo = subItem.name_ko ? (' (' + subItem.name_ko + ')') : '';
            var subItemJsonAttr = encodeURIComponent(JSON.stringify(subItem));

            tableHtml += '<tr>';
            tableHtml += '  <td class="align-middle text-center">' + subImgTag + '</td>';
            tableHtml += '  <td class="align-middle font-weight-bold ' + (isMaster ? 'text-primary' : 'text-white') + '">' + sId + (isMaster ? ' <span class="badge badge-primary px-1" style="font-size: 0.72rem;">대표</span>' : '') + '</td>';
            tableHtml += '  <td class="align-middle text-light">' + subNameOrg + subNameKo + '</td>';
            tableHtml += '  <td class="align-middle text-center">';
            if (!isMaster) {
                tableHtml += '<button type="button" class="btn btn-sm btn-outline-info font-weight-bold py-1 px-2 btn_open_sub_person_modal" data-sub-actor="' + subItemJsonAttr + '" style="font-size: 0.75rem; white-space: nowrap;">🔗 상세</button>';
            }
            tableHtml += '</td>';
            tableHtml += '  <td class="align-middle text-center" style="white-space: nowrap;">';
            if (!isMaster) {
                tableHtml += '    <button type="button" class="btn btn-sm btn-outline-primary font-weight-bold py-1 px-2 mr-1 btn_person_sub_set_master" data-person-id="' + p.id + '" data-sub-id="' + sId + '" style="font-size: 0.75rem;">★ 대표 지정</button>';
                tableHtml += '    <button type="button" class="btn btn-sm btn-outline-danger font-weight-bold py-1 px-2 btn_person_sub_split" data-person-id="' + p.id + '" data-sub-id="' + sId + '" style="font-size: 0.75rem;">✂ 그룹 분리</button>';
            } else {
                tableHtml += '    <span class="text-muted small font-weight-bold">현재 대표 인물</span>';
            }
            tableHtml += '  </td>';
            tableHtml += '</tr>';
        }

        $modal.find('#p_merged_sub_badges_container').html(badgesHtml);
        $modal.find('#p_merged_sub_tbody').html(tableHtml);
    } else {
        $subWrapper.hide();
    }

    // 소장 출연작의 표시 그룹과 등록 내부 코드 수를 분리한다.
    var totalWorks = renderPersonWorks(p, $modal);

    var modal_display_name = p.name_ko || p.name_org || p.name || p.name_en || '인물';

    if (!p.id) {
        $modal.find('#person_modal_title').text('[' + modal_display_name + '] 인물 상세 정보 (DB 미등록 - 조회 전용)');
        $modal.find('#btn_person_save')
            .prop('disabled', true)
            .addClass('disabled')
            .text('저장 불가 (DB 미등록)')
            .attr('title', '크롤링 DB에 등록되지 않은 배우는 수동 추가 및 저장이 제한됩니다.');
        $modal.find('#btn_open_person_crop_modal')
            .prop('disabled', true)
            .addClass('disabled')
            .attr('title', 'DB에 등록되지 않은 배우는 사진 편집을 사용할 수 없습니다.');
        $modal.find('.btn_person_reset_user').prop('disabled', true).addClass('disabled');
        $modal.find('#btn_person_manage_toggle, .btn_person_sync_image, #btn_sync_actor_works').prop('disabled', true).addClass('disabled');
        if (totalWorks === 0) {
            $modal.find('#p_modal_works_container').html('<span class="text-warning small py-1">⚠️ 크롤링 DB에 등록되지 않은 배우입니다. (신규 수동 추가 및 저장 불가)</span>');
        }
    } else {
        $modal.find('#person_modal_title').text('[' + modal_display_name + '] 인물 상세 정보 편집');
        $modal.find('#btn_person_save')
            .prop('disabled', false)
            .removeClass('disabled')
            .text('저장')
            .attr('title', '인물 정보 저장');
        $modal.find('#btn_open_person_crop_modal')
            .prop('disabled', false)
            .removeClass('disabled')
            .removeAttr('title');
        $modal.find('.btn_person_reset_user').prop('disabled', false).removeClass('disabled');
        $modal.find('#btn_person_manage_toggle, #btn_sync_actor_works').prop('disabled', false).removeClass('disabled');
        var canSyncImage = !!p.person_idx && (dom === 'JAV' || dom === 'WESTERN');
        $modal.find('.btn_person_sync_image').prop('disabled', !canSyncImage).toggleClass('disabled', !canSyncImage);
    }
}

// 인물 모달 단일 공용 로더
function itemImageDisplayUrl(url) {
    var stamp = itemImageDisplayVersions[getCleanSourceUrl(url)];
    return stamp && url ? url + (url.indexOf('?') === -1 ? '?' : '&') + '_t=' + stamp : url;
}
function refreshItemImageDisplayCache(data, newUrl) {
    var jd = data ? itemImageData(data) : {}, stored = data && (data.stored_images || jd.stored_images) || {};
    [newUrl,stored.poster_url,stored.landscape_url].forEach(function(url) {
        if (typeof url === 'string' && url) itemImageDisplayVersions[getCleanSourceUrl(url)] = Date.now();
    });
}
function buildItemImageGallery(row) {
    var jd = itemImageData(row), original = jd.original || {}, origThumb = original.thumb || {};
    function first(value) { return Array.isArray(value) ? value[0] || '' : value || ''; }
    var raw_p_url = first(origThumb.poster), raw_pl_url = first(origThumb.landscape);
    if (isLocalServerMediaUrl(raw_p_url)) raw_p_url = '';
    if (isLocalServerMediaUrl(raw_pl_url)) raw_pl_url = '';
    var raw_fanarts = Array.isArray(original.fanart) ? original.fanart : [];
    var media = (Array.isArray(jd.media) ? jd.media : []).concat(Array.isArray(row.media) ? row.media : [],
        jd.extra_info && Array.isArray(jd.extra_info._storage_media) ? jd.extra_info._storage_media : []);
    var stored = jd.stored_images || row.stored_images;
    function storedAsset(kind) {
        var assets = media.filter(function(m) { return m && m.media_type === kind && m.url &&
            (m.gdrive_fileid || m.relative_path || m.is_user || ['gdrive','local','image_server','user'].indexOf(m.source) !== -1); });
        return assets.find(function(m) { return m.is_user || m.source === 'user'; }) || assets[0];
    }
    function finalUrl(kind) {
        if (stored) return stored[kind + '_url'] || '';
        var asset = storedAsset(kind);
        if (asset) return asset.url;
        var value = row[kind + '_url'] || jd[kind + '_url'];
        if (value) return value;
        var thumb = (Array.isArray(jd.thumb) ? jd.thumb : []).find(function(t) { return t && t.aspect === kind; });
        return thumb && thumb.value || '';
    }
    var final_p_url = finalUrl('poster'), final_pl_url = finalUrl('landscape');
    var previewList = [];
    var addedRawKeys = new Set();

    if (final_p_url) {
        var cleanFinalP = getCleanSourceUrl(final_p_url);
        var isLocalP = isLocalServerMediaUrl(final_p_url);
        var isGdriveP = final_p_url.indexOf('drive.google.com') !== -1;
        if (cleanFinalP && !addedRawKeys.has(cleanFinalP)) {
            previewList.push({
                url: itemImageDisplayUrl(getDisplayMediaUrl(final_p_url, row.site, null, row.category)),
                type: isGdriveP ? 'Poster (GDrive)' : (isLocalP ? 'Poster' : 'Poster (Site)'),
                is_final: isLocalP || isGdriveP
            });
            addedRawKeys.add(cleanFinalP);
        }
    }

    if (final_pl_url) {
        var cleanFinalPl = getCleanSourceUrl(final_pl_url);
        var isLocalPl = isLocalServerMediaUrl(final_pl_url);
        var isGdrivePl = final_pl_url.indexOf('drive.google.com') !== -1;
        if (cleanFinalPl && !addedRawKeys.has(cleanFinalPl)) {
            previewList.push({
                url: itemImageDisplayUrl(getDisplayMediaUrl(final_pl_url, row.site, null, row.category)),
                type: isGdrivePl ? 'Landscape (GDrive)' : (isLocalPl ? 'Landscape' : 'Landscape (Site)'),
                is_final: isLocalPl || isGdrivePl
            });
            addedRawKeys.add(cleanFinalPl);
        }
    }

    media.filter(function(m) { return m && m.media_type === 'fanart' && m.url; }).forEach(function(m,i) {
        var key = getCleanSourceUrl(m.url);
        if (key && !addedRawKeys.has(key)) {
            previewList.push({url:itemImageDisplayUrl(getDisplayMediaUrl(m.url,row.site,null,row.category)),type:'Art #' + (i + 1),is_final:true});
            addedRawKeys.add(key);
        }
    });
    if (jd.fanart && Array.isArray(jd.fanart)) {
        jd.fanart.forEach(function(f_url, a_i){
            if (!f_url) return;
            var cleanFa = getCleanSourceUrl(f_url);
            var isLocalFa = isLocalServerMediaUrl(f_url);
            var isGdriveFa = f_url.indexOf('drive.google.com') !== -1 || f_url.indexOf('googleusercontent.com') !== -1;
            if (cleanFa && !addedRawKeys.has(cleanFa)) {
                var typeLabel = isGdriveFa ? ('Art (GDrive) #' + (a_i + 1)) : (isLocalFa ? ('Local Art #' + (a_i + 1)) : ('Art #' + (a_i + 1)));
                previewList.push({
                    url: itemImageDisplayUrl(getDisplayMediaUrl(f_url, row.site, null, row.category)),
                    type: typeLabel,
                    is_final: isLocalFa || isGdriveFa
                });
                addedRawKeys.add(cleanFa);
            }
        });
    }

    if (raw_p_url) {
        var cleanSiteP = getCleanSourceUrl(raw_p_url);
        if (cleanSiteP && !addedRawKeys.has(cleanSiteP) && !isLocalServerMediaUrl(cleanSiteP)) {
            previewList.push({
                url: itemImageDisplayUrl(getDisplayMediaUrl(raw_p_url, row.site, null, row.category)),
                type: 'Poster (Site)',
                is_final: false
            });
            addedRawKeys.add(cleanSiteP);
        }
    }

    if (raw_pl_url) {
        var cleanSitePl = getCleanSourceUrl(raw_pl_url);
        if (cleanSitePl && !addedRawKeys.has(cleanSitePl) && !isLocalServerMediaUrl(cleanSitePl)) {
            previewList.push({
                url: itemImageDisplayUrl(getDisplayMediaUrl(raw_pl_url, row.site, null, row.category)),
                type: 'Landscape (Site)',
                is_final: false
            });
            addedRawKeys.add(cleanSitePl);
        }
    }

    if (raw_fanarts.length > 0) {
        raw_fanarts.forEach(function(rf_url, rf_i){
            if (!rf_url) return;
            var cleanSiteOfa = getCleanSourceUrl(rf_url);
            if (cleanSiteOfa && !addedRawKeys.has(cleanSiteOfa) && !isLocalServerMediaUrl(cleanSiteOfa)) {
                previewList.push({
                    url: itemImageDisplayUrl(getDisplayMediaUrl(rf_url, row.site, null, row.category)),
                    type: 'Site Art #' + (rf_i + 1),
                    is_final: false
                });
                addedRawKeys.add(cleanSiteOfa);
            }
        });
    }

    return {images:previewList,poster:final_p_url,landscape:final_pl_url,media:media};
}
function syncItemImageFields($modal, gallery) {
    ['poster','landscape'].forEach(function(kind) {
        var url = gallery[kind] || '';
        function fileId(value) {
            value = getCleanSourceUrl(value || '');
            if (!/^https?:\/\/(?:drive\.google\.com|(?:[^/]+\.)?googleusercontent\.com)\//i.test(value)) return '';
            var match = value.match(/[?&]id=([^&#]+)/) || value.match(/\/d\/([^/?#]+)/);
            if (!match) return '';
            try { return decodeURIComponent(match[1]); } catch (err) { return match[1]; }
        }
        var id = fileId(url);
        var asset = gallery.media.find(function(m) { return m && m.media_type === kind && m.relative_path && url &&
            (m.url === url || id && (m.gdrive_fileid || fileId(m.url)) === id); });
        $modal.find('#edit_' + kind + '_url_final').val(url).css('cursor',url ? 'pointer' : 'default')
            .attr('title',url ? '클릭하여 이미지 크게 보기' : '')
            .attr('placeholder',/drive\.google\.com|googleusercontent\.com/.test(url) ? '구글 썸네일 URL 없음' : '이미지 서버 / 최종 URL 없음');
        $modal.find('#edit_' + kind + '_relative_path').val(asset ? asset.relative_path : '')
            .attr('placeholder',url ? '저장 경로 미기록 (미디어 재동기화 시 등록)' : '저장된 이미지 경로 없음');
    });
}

function westernFingerprintCommand(action, code, payload, done) {
    return $.ajax({url:'/metadata/ajax/western/command', type:'POST', dataType:'json',
        data:{command:'db_fingerprint_' + action, arg1:code, arg2:JSON.stringify(payload || {})},
        success:done, error:function(){ done({ret:'error', msg:'지문 요청 결과를 확인하지 못했습니다. 내역을 다시 확인하세요.'}); }});
}

function renderWesternFingerprints($modal, row, fps) {
    var $section = $modal.find('.western-fingerprint-section');
    $section.toggle(row.category === 'WESTERN');
    if (row.category !== 'WESTERN') return;
    var $list = $section.find('.western-fingerprint-list').empty();
    (fps || []).forEach(function(fp) {
        var $line = $('<div class="mb-1 text-break"></div>');
        $('<span></span>').text(fp.algorithm + ' / ' + fp.source + ' / ' + (fp.hash || fp.hash_value || '')).appendTo($line);
        if (fp.source === 'user' || fp.source === 'user_verified') {
            $('<button type="button" class="btn btn-sm btn-outline-danger ml-2 western-fingerprint-remove">삭제</button>').data('fp',fp).appendTo($line);
            $('<button type="button" class="btn btn-sm btn-outline-secondary ml-2 western-fingerprint-rebind">대상 정정</button>').data('fp',fp).appendTo($line);
        }
        $list.append($line);
    });
    if (!(fps || []).length) $list.text('등록된 지문이 없습니다.');
}

function refreshWesternFingerprints($modal, row) {
    westernFingerprintCommand('list', row.code, {}, function(ret) {
        if (!itemModalCurrent($modal,row) || ret.ret !== 'success') return;
        var jd = row.json_data;
        if (typeof jd === 'string') jd = JSON.parse(jd);
        jd = jd || {}; jd.extra_info = jd.extra_info || {};
        jd.fingerprints = ret.data.fingerprints;
        jd.extra_info.fingerprints = ret.data.fingerprints;
        row.json_data = jd;
        renderWesternFingerprints($modal,row,ret.data.fingerprints);
    });
}

function confirmWesternFingerprint(message, confirmAction) {
    var $dialog = $('<div class="modal fade" tabindex="-1"><div class="modal-dialog"><div class="modal-content"><div class="modal-header"><h5>사용자 지문 정정 확인</h5></div><div class="modal-body"></div><div class="modal-footer"><button type="button" class="btn btn-secondary" data-dismiss="modal">취소</button><button type="button" class="btn btn-primary fingerprint-confirm">확인</button></div></div></div></div>');
    $dialog.find('.modal-body').text(message);
    $dialog.find('.fingerprint-confirm').one('click',function(){ $dialog.modal('hide'); confirmAction(); });
    $dialog.on('hidden.bs.modal',function(){ $dialog.remove(); });
    $('body').append($dialog); $dialog.modal('show');
}

$(document).on('input', '.western-fingerprint-path', function() {
    var $section = $(this).closest('.western-fingerprint-section');
    $section.removeData('computed').find('.western-fingerprint-add').prop('disabled',true);
});

$(document).on('click', '.western-fingerprint-calculate, .western-fingerprint-add, .western-fingerprint-remove, .western-fingerprint-rebind', function() {
    var $button = $(this), $modal = $button.closest('.modal'), row = $modal.data('row_data');
    if (!row || row.category !== 'WESTERN') return;
    var $section = $modal.find('.western-fingerprint-section'), $status = $section.find('.western-fingerprint-status');
    function submit(action, target, payload) {
        if (!itemModalCurrent($modal,row)) return;
        $button.prop('disabled',true);
        westernFingerprintCommand(action,target,payload,function(ret) {
            if (!itemModalCurrent($modal,row)) return;
            $button.prop('disabled',false);
            $status.text(ret.msg || '');
            if (ret.ret === 'confirm') {
                confirmWesternFingerprint(ret.msg + '\n기존 작품: ' + ret.data.conflicts.join(', ') + '\n새 작품: ' + target, function(){
                    submit('rebind',target,Object.assign({},payload,{confirm:true}));
                });
            } else if (ret.ret === 'success' && action === 'calculate') {
                if ($section.find('.western-fingerprint-path').val() !== payload.path) return;
                $section.data('computed',ret.data);
                $section.find('.western-fingerprint-add').prop('disabled',false);
                $status.text('OSHASH: ' + ret.data.hash + '\n기존 연결: ' + ret.data.matches.map(function(m){ return m.code + ' (' + m.fingerprint_source + ')'; }).join(', '));
            } else if (ret.ret === 'success') {
                refreshWesternFingerprints($modal,row);
            }
        });
    }
    if ($button.hasClass('western-fingerprint-calculate')) {
        $section.removeData('computed').find('.western-fingerprint-add').prop('disabled',true);
        submit('calculate',row.code,{path:$section.find('.western-fingerprint-path').val()});
    } else if ($button.hasClass('western-fingerprint-add')) {
        var computed = $section.data('computed');
        if (computed) submit('add',row.code,{algorithm:'OSHASH',hash:computed.hash});
    } else if ($button.hasClass('western-fingerprint-remove')) {
        submit('remove',row.code,$button.data('fp'));
    } else {
        var fp = $button.data('fp');
        var $target = $('<input class="form-control mt-2" placeholder="정확한 WESTERN 내부 코드 (WSS_/WPS_/WPM_...)">');
        $status.empty().append($target);
        $('<button type="button" class="btn btn-sm btn-primary mt-2">정정 대상 확인</button>').appendTo($status).one('click',function(){
            var code = $target.val().trim();
            if (!code) return;
            confirmWesternFingerprint(row.code + ' → ' + code + ' 사용자 지문을 정정하시겠습니까?',function(){ submit('rebind',code,Object.assign({},fp,{confirm:true})); });
        });
    }
});

function renderDbEditModalContent(row, $modal) {
    if (!row) return;
    $modal = $modal || $('#dbEditModal');
    var pendingImageDetail = $modal.data('imageDetailToken');
    if (pendingImageDetail && !pendingImageDetail.applying && pendingImageDetail.cancel) pendingImageDetail.cancel();
    var pendingSave = $modal.data('dbEditSaveToken');
    if (pendingSave && pendingSave.cancel) pendingSave.cancel();
    var previousRow = $modal.data('row_data');
    var uncertain = previousRow && previousRow.code === row.code && previousRow.category === row.category && $modal.data('imageWriteUncertain');

    var jd = row.json_data;
    if (typeof jd === 'string') { try { jd = JSON.parse(jd); } catch (err) { jd = {}; } }
    if (!jd || typeof jd !== 'object') jd = {};

    var rawActors = jd.actor || (jd.extra_info && (jd.extra_info._actors || jd.extra_info.actor_cache)) || [];
    var actorsList = Array.isArray(rawActors) ? rawActors.map(function(actor){
        if (typeof actor === 'string') return { name_org: actor, name_ko: '', name_en: '', role: '출연' };
        if (!actor || typeof actor !== 'object') return null;
        return {
            name_org: actor.name_org || actor.name || '',
            name_ko: actor.name_ko || '',
            name_en: actor.name_en || '',
            thumb: actor.thumb || '',
            actor_idx: actor.actor_idx || actor.person_idx || '',
            gender: actor.gender || (actor.extra_info && actor.extra_info.gender) || '',
            role: actor.role || '출연'
        };
    }).filter(Boolean) : [];

    var rawOverrides = (jd.extra_info && jd.extra_info._actor_manual_overrides) ? jd.extra_info._actor_manual_overrides : { included: [], excluded: [] };
    var actorOverrides = {
        included: Array.isArray(rawOverrides.included) ? JSON.parse(JSON.stringify(rawOverrides.included)) : [],
        excluded: Array.isArray(rawOverrides.excluded) ? JSON.parse(JSON.stringify(rawOverrides.excluded)) : []
    };

    $modal.data('edit_actors', actorsList);
    $modal.data('actor_overrides', actorOverrides);
    $modal.data('initial_actors', JSON.parse(JSON.stringify(actorsList)));
    $modal.data('initial_overrides', JSON.parse(JSON.stringify(actorOverrides)));
    render_actor_badges($modal);

    var info_url_val = (jd.extra_info && jd.extra_info.info_url) || (jd.spec_data && jd.spec_data.info_url) || jd.info_url || row.info_url || '';
    $modal.find('#edit_info_url').val(info_url_val);

    var orig_data = jd.original || {};
    var orig_thumb = orig_data.thumb || {};
    var orig_extras = orig_data.extras || [];
    var raw_p_url = orig_thumb.poster || '';
    var raw_pl_url = orig_thumb.landscape || '';
    var raw_fanarts = Array.isArray(orig_data.fanart) ? orig_data.fanart : [];

    if (isLocalServerMediaUrl(raw_p_url)) raw_p_url = '';
    if (isLocalServerMediaUrl(raw_pl_url)) raw_pl_url = '';

    var raw_trailer_url = '';
    if (Array.isArray(orig_extras) && orig_extras.length > 0) {
        raw_trailer_url = orig_extras[0].content_url || '';
    } else if (typeof orig_data.trailer === 'string') {
        raw_trailer_url = orig_data.trailer;
    }

    var imageState = buildItemImageGallery(row);
    var final_p_url = imageState.poster, final_pl_url = imageState.landscape;
    var final_trailer_url = '';

    if (jd.extras && Array.isArray(jd.extras)) {
        var ex_tr = jd.extras.find(function(ex){ return ex && ex.content_type === 'trailer' && ex.content_url; });
        if (ex_tr) final_trailer_url = ex_tr.content_url;
    }

    var previewList = imageState.images;
    $modal.data('preview_images', previewList);
    $modal.data('preview_idx', 0);
    update_modal_image_preview($modal);

    $modal.data('row_data', row).data('imageWriteBusy',false).data('imageWriteUncertain',!!uncertain).data('dbEditSaving',false).data('imageDetailLoading',false).data('imageDetailFailed',false);
    $modal.find('.western-fingerprint-section').removeData('computed').find('.western-fingerprint-path').val('');
    $modal.find('.western-fingerprint-add').prop('disabled',true);
    $modal.find('.western-fingerprint-status').text('계산은 읽기 전용이며, 추가/정정/삭제는 일반 메타 저장과 별도로 즉시 반영됩니다.');
    renderWesternFingerprints($modal,row,jd.fingerprints || (jd.extra_info || {}).fingerprints || []);
    resetItemImageToolInputs($modal);
    $modal.find('.user-image-tools').toggle(['JAV_CEN','JAV_UNCEN','WESTERN'].indexOf(row.category) !== -1);
    $modal.find('.user-image-tools').each(function() {
        var $tools = $(this);
        $tools.find('.user-image-save').text('_' + $tools.data('type') + '_user 저장');
        $tools.find('.user-image-status').text('선택·미리보기 후 저장하세요 (JPEG/PNG/WebP, 32MB).');
    });
    itemImageButtons($modal);

    $modal.find('#edit_code').val(row.code || '');
    $modal.find('#edit_code_view').val(row.code || '');
    $modal.find('#edit_ui_code').val(row.ui_code || jd.ui_code || row.code || '');
    $modal.find('#edit_site').val(row.site || jd.site || '');

    var ratingVal = '';
    if (jd.rating !== undefined && jd.rating !== null && jd.rating !== '' && jd.rating !== 0) {
        ratingVal = jd.rating;
    } else if (Array.isArray(jd.ratings) && jd.ratings.length > 0 && jd.ratings[0].value !== undefined) {
        ratingVal = jd.ratings[0].value;
    } else if (row.rating !== undefined && row.rating !== null && row.rating !== 0) {
        ratingVal = row.rating;
    }
    $modal.find('#edit_rating').val(ratingVal);

    $modal.find('#edit_premiered').val(jd.premiered || row.premiered || '');
    $modal.find('#edit_year').val(jd.year || row.year || '');
    $modal.find('#edit_runtime').val(jd.runtime || row.runtime || '');
    $modal.find('#edit_studio').val(jd.studio || row.studio || '');
    $modal.find('#edit_series').val(jd.series || row.series || '');
    $modal.find('#edit_director').val(jd.director || row.director || '');

    var currentCat = (row.category || get_list_context().category || '').toUpperCase();
    $modal.find('.btn_modal_refresh_auto_search').toggle(currentCat !== 'JAV_UNCEN');
    if (currentCat === 'GENERAL' || currentCat === 'MOVIE' || currentCat === 'KTV' || currentCat === 'FTV') {
        $modal.find('#div_edit_genres').removeClass('col-md-12').addClass('col-md-6');
        $modal.find('#div_edit_mpaa').show();
        $modal.find('#edit_mpaa').val(jd.mpaa || row.mpaa || '');
    } else {
        $modal.find('#div_edit_genres').removeClass('col-md-6').addClass('col-md-12');
        $modal.find('#div_edit_mpaa').hide();
        $modal.find('#edit_mpaa').val(jd.mpaa || row.mpaa || '');
    }

    $modal.find('#edit_title').val(row.title || jd.title || '');
    $modal.find('#edit_tagline').val(jd.tagline || row.tagline || '');

    var genreDisplayStr = '';
    if (Array.isArray(jd.genre) && jd.genre.length > 0) {
        genreDisplayStr = jd.genre.join(', ');
    } else if (Array.isArray(row.genre) && row.genre.length > 0) {
        genreDisplayStr = row.genre.join(', ');
    } else if (typeof row.genres === 'string' && row.genres.trim()) {
        genreDisplayStr = row.genres.trim();
    }
    $modal.find('#edit_genres').val(genreDisplayStr);

    $modal.find('#edit_poster_url').val(raw_p_url);
    $modal.find('#edit_poster_url_final').val(final_p_url).css('cursor', final_p_url ? 'pointer' : 'default').attr('title', final_p_url ? '클릭하여 이미지 크게 보기' : '');

    $modal.find('#edit_landscape_url').val(raw_pl_url);
    $modal.find('#edit_landscape_url_final').val(final_pl_url).css('cursor', final_pl_url ? 'pointer' : 'default').attr('title', final_pl_url ? '클릭하여 이미지 크게 보기' : '');

    syncItemImageFields($modal, imageState);

    // 프리뷰 클립을 배제한 순수 공식 예고편 URL 추출
    var official_trailer_url = raw_trailer_url || '';
    if (!official_trailer_url && final_trailer_url && final_trailer_url.indexOf('mode=preview_') === -1) {
        official_trailer_url = final_trailer_url;
    }

    $modal.find('#edit_trailer_url').val(official_trailer_url);

    // 공식 예고편이 실제로 존재할 때만 트레일러 재생 버튼 노출
    if (official_trailer_url && official_trailer_url.trim() !== '') {
        $modal.find('#btn_modal_play_trailer').show();
    } else {
        $modal.find('#btn_modal_play_trailer').hide();
    }

    // 아카이빙된 트레일러 및 프리뷰 클립 상태 바인딩 (프리뷰 클립 우선)
    var extraData = (jd.extra_info && typeof jd.extra_info === 'object') ? jd.extra_info : (row.extra_info || {});
    var previewClip = extraData.preview_clip;
    var trailerVideo = extraData.trailer_video;

    var isUncen = (window.location.pathname.indexOf('jav_uncensored') !== -1) || (row.category === 'JAV_UNCEN');
    var videoEndpoint = isUncen ? 'jav_video_un' : 'jav_video';
    var hostOrigin = window.location.origin;

    var getVideoUrl = function(clipObj) {
        if (!clipObj) return '';
        if (clipObj.storage_type === 'gdrive' && clipObj.google_fileid) {
            return hostOrigin + '/' + package_name + '/normal/' + videoEndpoint + '?mode=preview_gdrive&fileid=' + clipObj.google_fileid + '&cat=' + (row.category || get_list_context().category);
        } else if (clipObj.local_path) {
            return hostOrigin + '/' + package_name + '/normal/' + videoEndpoint + '?mode=preview_local&path=' + encodeURIComponent(clipObj.local_path);
        }
        return '';
    };

    var previewStreamUrl = getVideoUrl(previewClip);
    var trailerStreamUrl = getVideoUrl(trailerVideo);

    var hasPreview = Boolean(previewClip && (previewClip.google_fileid || previewClip.local_path));
    var hasSavedTrailer = Boolean(trailerVideo && (trailerVideo.google_fileid || trailerVideo.local_path));
    $modal.find('#edit_preview_url').val(previewStreamUrl);
    $modal.find('#edit_saved_trailer_url').val(trailerStreamUrl);
    $modal.find('#edit_preview_path').val(previewClip ? previewClip.relative_path || '' : '');
    $modal.find('#edit_saved_trailer_path').val(trailerVideo ? trailerVideo.relative_path || '' : '');
    $modal.find('#div_preview_clip_box, #btn_modal_play_preview').toggle(hasPreview);
    $modal.find('#div_saved_trailer_box, #btn_modal_play_saved_trailer').toggle(hasSavedTrailer);
    $modal.find('#btn_modal_create_preview').text(hasPreview ? '프리뷰 재생성' : '프리뷰 수동 생성');
    $modal.find('#badge_preview_status').text(hasPreview && hasSavedTrailer ? '트레일러 · 프리뷰 저장됨' : hasPreview ? '프리뷰 저장됨' : hasSavedTrailer ? '트레일러 저장됨' : '미저장');

    $modal.find('#div_preview_source_bar').hide();
    $modal.find('#input_preview_source_path').val(extraData.source_video_path || '');

    $modal.find('#edit_fanarts').val(raw_fanarts.join('\n'));
    $modal.find('#edit_plot').val(jd.plot || row.plot || '');

    var rawInfoUrl = (jd.extra_info && jd.extra_info.info_url) || (jd.spec_data && jd.spec_data.info_url) || row.info_url || '';
    $modal.find('#edit_info_url').val(rawInfoUrl);

    $modal.find('#db_edit_modal_title').text('[' + (row.code || '') + '] 메타데이터 편집');
    setDbEditDirty($modal, false);
}

// 작품 모달 단일 공용 로더
var movieModalRequest = null;

function loadAndOpenMovieModal(code, category, $sourceModal) {
    if (!code) return;
    var targetCat = category || get_list_context().category || 'JAV_CEN';
    code = String(code);
    targetCat = String(targetCat);
    if (movieModalRequest && movieModalRequest.code === code && movieModalRequest.category === targetCat) return;
    var previous = movieModalRequest;
    var request = {code: code, category: targetCat, xhr: null};
    movieModalRequest = request;
    if (previous && previous.xhr) previous.xhr.abort();

    $sourceModal = $sourceModal && $sourceModal.length ? $sourceModal : null;
    function finish() {
        if ($sourceModal) $sourceModal.off('hide.bs.modal.movieModalLoad', sourceClosed);
        if (movieModalRequest === request) movieModalRequest = null;
    }
    function sourceClosed(e) {
        if (e.target !== $sourceModal[0] || movieModalRequest !== request) return;
        movieModalRequest = null;
        if (request.xhr) request.xhr.abort();
        finish();
    }
    function failed(stage, error, details) {
        if (request.reported) return;
        request.reported = true;
        console.error('[MetaDB EditModal] ' + stage, {code: code, category: targetCat, details: details}, error);
        var messages = {
            server_lookup: '작품 정보를 조회하지 못했습니다. [서버 응답]',
            invalid_response: '서버가 올바르지 않은 작품 데이터를 반환했습니다.',
            transport: '서버 통신에 실패했습니다.',
            client_contract: '편집 기능을 실행하는 중 오류가 발생했습니다.',
            render: '작품 정보를 받았지만 편집 화면 구성에 실패했습니다.'
        };
        var message = messages[stage];
        if (stage === 'transport') {
            message += details.text_status === 'timeout' ? ' (시간 초과)' :
                details.text_status === 'parsererror' ? ' (응답 형식 오류)' :
                details.http_status ? ' (HTTP ' + details.http_status + ')' : ' (연결 오류)';
        }
        if (typeof notify === 'function') notify(message, 'warning');
    }
    if ($sourceModal) $sourceModal.on('hide.bs.modal.movieModalLoad', sourceClosed);
    try {
        request.xhr = metadataSendCommand('get_meta_by_code', code, targetCat, null, function(ret) {
            if (movieModalRequest !== request) return;
            var $modal;
            try {
                if ($sourceModal && !$sourceModal.hasClass('show')) return;
                if (ret && typeof ret === 'object' && typeof ret.ret === 'string' && ret.ret !== 'success') {
                    failed('server_lookup', null, {ret: ret.ret === 'error' ? 'error' : 'unexpected', has_message: Boolean(ret.msg)});
                    return;
                }
                if (!ret || ret.ret !== 'success' || !ret.data || typeof ret.data !== 'object' ||
                        Array.isArray(ret.data) || typeof ret.data.code !== 'string' || !ret.data.code.trim()) {
                    failed('invalid_response', null, {has_data: Boolean(ret && ret.data), data_type: typeof (ret && ret.data)});
                    return;
                }
                // Create a nested clone only once a complete detail response exists.
                $modal = getOrCreateModal('#dbEditModal');
                renderDbEditModalContent(ret.data, $modal);
                $modal.modal('show');
            } catch (error) {
                if ($modal && $modal.hasClass('dynamic-modal-clone') && !$modal.hasClass('show')) $modal.remove();
                failed('render', error, {server_lookup: 'success'});
            } finally {
                finish();
            }
        });
        if (!request.xhr || typeof request.xhr.fail !== 'function' || typeof request.xhr.always !== 'function' ||
                typeof request.xhr.abort !== 'function') {
            throw new TypeError('metadataSendCommand must return a jqXHR with fail/always/abort');
        }
        request.xhr.fail(function(xhr, status) {
            if (movieModalRequest === request && status !== 'abort') {
                failed('transport', null, {http_status: Number(xhr.status) || 0,
                    text_status: ['timeout', 'parsererror', 'error'].indexOf(status) >= 0 ? status : 'unknown'});
            }
        }).always(finish);
    } catch (error) {
        if (movieModalRequest === request) {
            failed('client_contract', error, {function_name: 'metadataSendCommand', step: 'request_setup'});
            finish();
            if (request.xhr && typeof request.xhr.abort === 'function') request.xhr.abort();
        }
    }
}

// 모달 내부 갱신 작업 시 오버레이 스피너 및 푸터 버튼 상태 제어 헬퍼
function setModalLoadingState($modal, isLoading, actionText, $btn) {
    if (!$modal || !$modal.length) return;
    var $body = $modal.find('.modal-body');

    if (isLoading) {
        var loadingRow = $modal.data('row_data');
        $modal.off('hidden.bs.modal.dbEditOperation').on('hidden.bs.modal.dbEditOperation',function(e) {
            if (e.target !== $modal[0] || $modal.data('row_data') !== loadingRow) return;
            if ($modal.data('imageWriteBusy') && !$modal.data('imageDetailLoading')) $modal.data('imageWriteUncertain',true);
            $modal.data('imageWriteBusy',false);
            setModalLoadingState($modal,false,'',$btn);
        });
        $body.css('position', 'relative');
        if ($body.find('.modal-body-overlay').length === 0) {
            var overlayHtml = '<div class="modal-body-overlay d-flex flex-column align-items-center justify-content-center position-absolute w-100 h-100" style="top:0; left:0; background: rgba(13, 17, 23, 0.75); z-index: 1050; backdrop-filter: blur(2px); border-radius: 4px;">' +
                '<div class="spinner-border text-info mb-3" role="status" style="width: 2.8rem; height: 2.8rem;"></div>' +
                '<span class="text-white font-weight-bold" id="modal_refresh_status_text" style="font-size: 0.95rem;">' + (actionText || '데이터 갱신 중...') + '</span>' +
                '</div>';
            $body.append(overlayHtml);
        } else {
            $body.find('#modal_refresh_status_text').text(actionText || '데이터 갱신 중...');
        }

        if ($btn && $btn.length) {
            $btn.data('orig-html', $btn.html());
            $btn.prop('disabled', true).html('<span class="spinner-border spinner-border-sm mr-1" role="status"></span>처리 중...');
        }
        $modal.find('#btn_save_db_edit, #btn_apply_db_edit').prop('disabled', true);
    } else {
        $body.find('.modal-body-overlay').remove();
        if ($btn && $btn.length && $btn.data('orig-html')) {
            $btn.prop('disabled', false).html($btn.data('orig-html'));
        }
        $modal.find('#btn_save_db_edit, #btn_apply_db_edit').prop('disabled', false);
        itemImageButtons($modal);
    }
}

function reloadDbEditModalData(code, category, $modal, callback, refreshImages) {
    if (!code) {
        if (typeof callback === 'function') callback();
        return;
    }
    $modal = $modal || $('#dbEditModal');
    var row = $modal.data('row_data') || {};
    var target_cat = category || row.category || get_list_context().category || 'JAV_CEN';

    var token = {}, settled = false, originalCode = row.code, originalCategory = row.category;
    function current() {
        return itemModalCurrent($modal,row) && row.code === originalCode && row.category === originalCategory && $modal.data('imageDetailToken') === token;
    }
    function finish(ok, cancelled) {
        if (settled) return;
        settled = true;
        if ($modal.data('imageDetailToken') === token) {
            $modal.removeData('imageDetailToken').data('imageDetailLoading',false).data('imageDetailFailed',!ok && !cancelled);
            setModalLoadingState($modal,false);
        }
        if (!ok && !cancelled && typeof notify === 'function') notify('최신 작품 상세를 다시 조회하지 못했습니다. 저장 상태 새조회 또는 모달을 다시 열어 확인하세요.', 'warning');
        if (typeof callback === 'function') callback(!!ok,!!cancelled);
    }
    if (!itemModalCurrent($modal,row)) { finish(false,true); return; }
    var previous = $modal.data('imageDetailToken');
    if (previous && previous.cancel) previous.cancel();
    token.cancel = function() { finish(false,true); };
    $modal.data('imageDetailToken',token).data('imageDetailLoading',true);
    $modal.off('hidden.bs.modal.imageDetail').on('hidden.bs.modal.imageDetail',function(e) {
        if (e.target === $modal[0]) token.cancel();
    });
    itemImageButtons($modal);
    try {
        return metadataSendCommand('get_meta_by_code', String(code), String(target_cat), null, function(ret){
            if (settled) return;
            if (!current()) { finish(false,true); return; }
            try {
                var fresh = ret && ret.ret === 'success' && ret.data;
                if (!fresh || Array.isArray(fresh) || fresh.code !== String(code) || fresh.category !== String(target_cat) || !fresh.json_data) { finish(false); return; }
                var detail = typeof fresh.json_data === 'string' ? JSON.parse(fresh.json_data) : fresh.json_data;
                if (!detail || typeof detail !== 'object' || Array.isArray(detail)) { finish(false); return; }
                token.applying = true;
                if (refreshImages) refreshItemImageDisplayCache(fresh);
                renderDbEditModalContent(fresh, $modal);
                window.globalRequestSearch(null, true);
                finish(true);
            } catch (err) { finish(false); }
        },null,false).fail(function() { finish(false,!current()); }).always(function() {
            if (!settled) finish(false,!current());
        });
    } catch (err) { finish(false,!current()); }
}

var isPersonModalLoading = false;

function loadAndOpenPersonModal(targetIdentifier, targetDomain, $targetModal) {
    if (!targetIdentifier) return;
    if (isPersonModalLoading) return;
    isPersonModalLoading = true;

    var $modal = $targetModal || getOrCreateModal('#personEditModal');
    var domain = targetDomain || (get_current_module_sub() === 'western' ? 'WESTERN' : 'JAV');

    $modal.find('#p_modal_works_container').html('<div class="d-flex align-items-center py-2 text-info small"><span class="spinner-border spinner-border-sm mr-2" role="status"></span>실시간 소장 출연작 정보 조회 중...</div>');
    $modal.modal('show');

    globalSendCommand('person_get_detailed', String(targetIdentifier), String(domain), null, function(ret){
        isPersonModalLoading = false;
        if (ret && ret.ret === 'success' && ret.data) {
            renderPersonModalContent(ret.data, $modal);
        } else {
            globalSendCommand('person_search', String(targetIdentifier), String(domain), JSON.stringify({ include_aliases: true }), function(sRet){
                if (sRet && sRet.ret === 'success' && sRet.data && sRet.data.length > 0) {
                    renderPersonModalContent(sRet.data[0], $modal);
                } else {
                    var dummyUnregPerson = {
                        id: null,
                        domain: domain,
                        person_idx: '',
                        name_org: targetIdentifier,
                        name_ko: targetIdentifier,
                        name_en: '',
                        thumb: '',
                        media_src: {},
                        works: {},
                        works_detailed: {},
                        extra_info: {}
                    };
                    renderPersonModalContent(dummyUnregPerson, $modal);
                    if (typeof notify === 'function') notify('[' + targetIdentifier + '] DB에 등록되지 않은 배우입니다. (수동 추가 불가)', 'warning');
                }
            });
        }
    });
}

$(document).on('click', '.btn_edit_person', function(e){
    e.preventDefault();
    var idx = $(this).data('idx');
    var p = current_person_data[idx];
    if (p) {
        loadAndOpenPersonModal(p.person_idx || p.name_org || p.name_ko || p.id, p.domain || 'JAV');
    }
});

$(document).on('click', '.person-name-clickable', function(e){
    e.preventDefault();
    e.stopPropagation();
    var idx = parseInt($(this).data('idx'), 10);
    var p = (current_person_data && !isNaN(idx) && idx >= 0 && idx < current_person_data.length) ? current_person_data[idx] : null;
    if (p) {
        loadAndOpenPersonModal(p.person_idx || p.name_org || p.name_ko || p.id, p.domain || 'JAV');
    }
});

$(document).on('click', '.actor-title-link-clickable', function(e){
    e.preventDefault();
    e.stopPropagation();

    var target = Number($(this).attr('data-db-person-id'));
    var domain = $(this).attr('data-domain') || $(this).data('domain') || 'JAV';
    if (!Number.isInteger(target) || target <= 0) return;

    loadAndOpenPersonModal(String(target), domain, null);
});

var isActorBadgeRequesting = false;

$(document).on('click', '.actor-badge-clickable', function(e){
    e.preventDefault();
    e.stopPropagation();

    if (isActorBadgeRequesting) return;

    var $badgeText = $(this);
    var $badgeContainer = $badgeText.closest('.badge');
    var actor_name = $badgeText.data('actor-name');
    var actor_idx = $badgeText.data('actor-idx');
    if (!actor_name && !actor_idx) return;

    var current_sub = get_current_module_sub();
    var domain = (current_sub === 'western') ? 'WESTERN' : 'JAV';

    isActorBadgeRequesting = true;
    var originalBadgeHtml = $badgeContainer.html();
    $badgeContainer.css({ 'pointer-events': 'none', 'opacity': '0.7' });
    $badgeText.append(' <span class="spinner-border spinner-border-sm text-info ml-1" role="status" style="width: 0.75rem; height: 0.75rem; vertical-align: middle;"></span>');

    loadAndOpenPersonModal(actor_idx || actor_name, domain, null);

    setTimeout(function(){
        isActorBadgeRequesting = false;
        $badgeContainer.css({ 'pointer-events': '', 'opacity': '' });
        $badgeContainer.html(originalBadgeHtml);
    }, 400);
});

$(document).on('click', '.work-badge-clickable', function(e){
    e.preventDefault();
    e.stopPropagation();

    var $badge = $(this);
    var code = $badge.attr('data-code') || $badge.data('code');
    var cat = $badge.attr('data-cat') || $badge.data('cat') || 'JAV_CEN';

    if (!code) return;

    loadAndOpenMovieModal(code, cat, $badge.closest('.modal'));
});

$(document).on('click', '#btn_search_actor_works', function(e){
    e.preventDefault();
    e.stopPropagation();
    var $modal = $(this).closest('.modal');
    var actor_name = $modal.find('#p_edit_name_ko').val() || $modal.find('#p_edit_name_org').val() || $modal.find('#p_edit_name_en').val();
    if (!actor_name) return;

    var domain = ($modal.find('#p_edit_domain').val() || 'JAV').toUpperCase();
    var target_sub = (domain === 'WESTERN') ? 'western' : 'jav_censored';

    var target_storage_pfx = target_sub + '_dblist_';
    localStorage.setItem(target_storage_pfx + 'search_word', actor_name);
    localStorage.setItem(target_storage_pfx + 'search_field', 'actor');
    localStorage.setItem(target_storage_pfx + 'current_page', '1');

    var target_url = '/' + package_name + '/' + target_sub + '/meta_list';
    window.open(target_url, '_blank');
});

function refreshPersonModalAfterSync($modal, personId, domain) {
    globalSendCommand('person_get_detailed', String(personId), String(domain), null, function(ret) {
        var current = $modal.data('person_data') || {};
        if (String(current.id) !== String(personId)) return;
        if (ret && ret.ret === 'success' && ret.data && String(ret.data.id) === String(personId)) {
            renderPersonModalContent(ret.data, $modal);
        } else if (typeof notify === 'function') {
            notify('동기화 후 인물 모달 정보를 갱신하지 못했습니다.', 'warning');
        }
    });
}

$(document).on('click', '.btn_person_sync_image', function(e){
    e.preventDefault();
    e.stopPropagation();

    var $btn = $(this);
    if ($btn.prop('disabled')) return;
    var $modal = $btn.closest('.modal');
    var pData = $modal.data('person_data') || {};
    var personIdx = pData.person_idx || $modal.find('#p_edit_idx').val();
    var domain = String(pData.domain || $modal.find('#p_edit_domain').val() || '').toUpperCase();
    if (!pData.id || !personIdx || (domain !== 'JAV' && domain !== 'WESTERN')) {
        if (typeof notify === 'function') notify('동기화할 등록 인물과 도메인을 확인하세요.', 'warning');
        return;
    }

    var original = $btn.text();
    $btn.prop('disabled', true).text('동기화 중...');
    globalSendCommand('person_sync_image', String(personIdx), domain, JSON.stringify({skip_existing: true}), function(ret){
        $btn.prop('disabled', false).text(original);
        if (ret && ret.ret === 'success') {
            if (typeof notify === 'function') {
                notify(ret.msg || (ret.skipped || !ret.is_updated ? '변경할 이미지가 없습니다.' : '인물 이미지 동기화 완료'),
                    ret.skipped || !ret.is_updated ? 'info' : 'success');
            }
        } else {
            if (typeof notify === 'function') notify(ret && ret.msg ? ret.msg : '인물 이미지 동기화에 실패했습니다.', 'warning');
        }
        refreshPersonModalAfterSync($modal, pData.id, domain);
    });
});

$(document).on('click', '#btn_sync_actor_works', function(e){
    e.preventDefault();
    e.stopPropagation();

    var $modal = $(this).closest('.modal');
    var pData = $modal.data('person_data') || {};
    var targetId = $modal.find('#p_edit_idx').val() || pData.person_idx || $modal.find('#p_edit_id').val() || pData.id;
    var domain = $modal.find('#p_edit_domain').val() || pData.domain || 'JAV';

    if (!targetId) {
        if (typeof notify === 'function') notify('검증할 인물 식별자가 없습니다.', 'warning');
        return;
    }

    var $btn = $(this);
    var origHtml = $btn.html();
    $btn.prop('disabled', true).html('<span class="spinner-border spinner-border-sm mr-1" role="status"></span>검증 중...');

    globalSendCommand('person_verify_works', String(targetId), String(domain), null, function(ret){
        $btn.prop('disabled', false).html(origHtml);
        if (ret && ret.ret === 'success') {
            var successMsg = ret.msg || '출연작 검증 및 동기화가 완료되었습니다.';
            if (typeof notify === 'function') notify(successMsg, 'success');
        } else {
            var errMsg = (ret && (ret.msg || ret.message)) ? (ret.msg || ret.message) : '출연작 검증에 실패했습니다.';
            if (typeof notify === 'function') notify(errMsg, 'warning');
        }
        refreshPersonModalAfterSync($modal, pData.id, domain);
    });
});

$(document).on('click', '#btn_person_refresh_site', function(e){
    e.preventDefault();
    e.stopPropagation();

    var $modal = $(this).closest('.modal');
    var pData = $modal.data('person_data') || {};
    var targetId = $modal.find('#p_edit_idx').val() || pData.person_idx || $modal.find('#p_edit_id').val() || pData.id;
    var domain = $modal.find('#p_edit_domain').val() || pData.domain || 'WESTERN';

    if (!targetId) {
        if (typeof notify === 'function') notify('조회할 인물 식별자가 없습니다.', 'warning');
        return;
    }

    var $btn = $(this);
    var origHtml = $btn.html();
    $btn.prop('disabled', true).html('<span class="spinner-border spinner-border-sm mr-1" role="status"></span>갱신 중...');

    globalSendCommand('person_refresh_from_site', String(targetId), String(domain), null, function(ret){
        $btn.prop('disabled', false).html(origHtml);
        if (ret && ret.ret === 'success') {
            if (typeof notify === 'function') notify(ret.msg, 'success');
            if (ret.data) {
                renderPersonModalContent(ret.data, $modal);
            }
            window.globalRequestSearch(null, true);
        } else {
            var errMsg = (ret && ret.msg) ? ret.msg : '정보 갱신에 실패했습니다.';
            if (typeof notify === 'function') notify(errMsg, 'warning');
        }
    });
});

$(document).on('click', '#btn_open_person_info_url', function(e) {
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    var url = $modal.find('#p_edit_info_url').val().trim();

    if (!url) {
        var pIdx = ($modal.find('#p_edit_idx').val() || '').trim();
        if (pIdx.startsWith('PS')) {
            url = 'https://stashdb.org/performers/' + pIdx.substring(2);
        } else if (pIdx.startsWith('PP') || pIdx.startsWith('PT')) {
            url = 'https://theporndb.net/performers/' + pIdx.substring(2);
        } else if (pIdx.startsWith('PA')) {
            var rawNum = pIdx.replace(/\D/g, '');
            if (rawNum) url = 'https://www.avdbs.com/menu/actor.php?actor_idx=' + rawNum;
        }
    }

    if (url && url.startsWith('http')) {
        window.open(url, '_blank');
    } else {
        if (typeof notify === 'function') notify('유효한 상세 정보 링크가 없습니다.', 'warning');
    }
});

$(document).on('click', '#btn_p_preview_prev', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    var images = $modal.data('p_preview_images') || p_modal_preview_images || [];
    var idx = ($modal.data('p_preview_idx') !== undefined) ? parseInt($modal.data('p_preview_idx'), 10) : 0;
    if (images.length <= 1) return;
    idx = (idx - 1 + images.length) % images.length;
    $modal.data('p_preview_idx', idx);
    update_p_modal_image_preview($modal);
});

$(document).on('click', '#btn_p_preview_next', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    var images = $modal.data('p_preview_images') || p_modal_preview_images || [];
    var idx = ($modal.data('p_preview_idx') !== undefined) ? parseInt($modal.data('p_preview_idx'), 10) : 0;
    if (images.length <= 1) return;
    idx = (idx + 1) % images.length;
    $modal.data('p_preview_idx', idx);
    update_p_modal_image_preview($modal);
});

$(document).on('click', '#btn_set_primary_person_photo', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    var images = $modal.data('p_preview_images') || [];
    var idx = $modal.data('p_preview_idx') || 0;
    if (images.length === 0) return;

    var cur = images[idx];
    $modal.find('#p_edit_thumb').val(cur.url);
    $modal.find('#p_edit_selected_primary_url').val(cur.url);

    images.forEach(function(item, i) {
        item.is_primary = (i === idx);
    });
    $modal.data('p_preview_images', images);

    update_p_modal_image_preview($modal);

    if (typeof notify === 'function') {
        notify('[' + cur.type + '] 이미지가 대표 프로필 사진으로 지정되었습니다.', 'success');
    }
});

$(document).on('input change', '#p_edit_thumb', function(){
    var $modal = $(this).closest('.modal');
    var url = $(this).val().trim();
    if (url) {
        $modal.find('#p_modal_preview_img').attr('src', url).attr('data-src', url).show();
        $modal.find('#p_modal_no_img').hide();
    } else {
        $modal.find('#p_modal_preview_img').attr('src', '').attr('data-src', '').hide();
        $modal.find('#p_modal_no_img').show();
    }
});

$(document).on('click', '#btn_person_save, #btn_save_person', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    var personId = $modal.find('#p_edit_id').val();
    if (!personId) {
        if (typeof notify === 'function') notify('크롤링 DB에 등록되지 않은 배우는 수동으로 추가하거나 저장할 수 없습니다.', 'warning');
        return;
    }
    var heightVal = parseInt($modal.find('#p_edit_height').val(), 10);
    var site_img_urls_text = $modal.find('#p_edit_site_img_urls').val().split(/\r?\n/).map(function(v){ return v.trim(); }).filter(Boolean);

    var payload = {
        id: $modal.find('#p_edit_id').val() ? parseInt($modal.find('#p_edit_id').val(), 10) : null,
        domain: $modal.find('#p_edit_domain').val(),
        gender: $modal.find('#p_edit_gender').val() || 'female',
        person_idx: $modal.find('#p_edit_idx').val().trim(),
        name_org: $modal.find('#p_edit_name_org').val().trim(),
        name_ko: $modal.find('#p_edit_name_ko').val().trim(),
        name_en: $modal.find('#p_edit_name_en').val().trim(),
        thumb: $modal.find('#p_edit_thumb').val().trim(),
        selected_primary_url: $modal.find('#p_edit_selected_primary_url').val().trim(),
        aliases: $modal.find('#p_edit_aliases').val().trim(),
        birth: $modal.find('#p_edit_birth').val().trim(),
        height: (heightVal > 0) ? heightVal : null,
        debut: $modal.find('#p_edit_debut').val().trim(),
        body_size: $modal.find('#p_edit_body_size').val().trim(),
        bra_size: $modal.find('#p_edit_bra_size').val().trim(),
        info_url: $modal.find('#p_edit_info_url').val().trim(),
        agency: $modal.find('#p_edit_agency').val().trim(),
        blood: $modal.find('#p_edit_blood').val().trim(),
        hobby: $modal.find('#p_edit_hobby').val().trim(),
        local_img_path: $modal.find('#p_edit_local_img_path').val().trim(),
        google_fileid: $modal.find('#p_edit_google_fileid').val().trim(),
        custom_user_google_fileid: $modal.find('#p_edit_custom_user_google_fileid').data('managed-google-fileid')
            ? ''
            : (($modal.find('#p_edit_custom_user_google_fileid').val() || '').trim()),
        site_img_url: ($modal.find('#p_edit_site_img_url').val() || '').trim(),
        site_img_urls: site_img_urls_text,
        person_type: 'actor'
    };

    if (payload.domain === 'WESTERN') { delete payload.local_img_path; delete payload.google_fileid; }

    if (payload.domain === 'JAV' && !payload.name_ko) {
        if (typeof notify === 'function') notify('JAV 인물은 한국어 표기명(name_ko)이 필수입니다.', 'warning');
        return;
    }

    if (!payload.name_org && !payload.name_ko) {
        if (typeof notify === 'function') notify('원문 이름 또는 한국어 표기명을 입력하세요.', 'warning');
        return;
    }

    globalSendCommand('person_save', JSON.stringify(payload), null, null, function(ret){
        if (ret.ret === 'success') {
            if (typeof notify === 'function') notify(ret.msg, 'success');
            $modal.modal('hide');
            window.globalRequestSearch(null, true);
        } else {
            if (typeof notify === 'function') notify('저장 실패: ' + ret.msg, 'warning');
        }
    });

});

$(document).on('click', '.btn_person_reset_user', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    var personId = $modal.find('#p_edit_id').val();
    var resetType = $(this).data('reset-type');
    if (!personId) return;

    var labels = {
        text: '수동 텍스트 편집',
        image: '사용자 이미지 파일',
        all: '모든 사용자 데이터와 사용자 이미지 파일'
    };
    var label = labels[resetType] || '사용자 데이터';
    if (!confirm('[' + label + ']을 초기화합니다.\n사용자 이미지 초기화가 포함된 경우 실제 파일도 삭제됩니다.\n계속하시겠습니까?')) return;

    var $button = $(this);
    $button.prop('disabled', true);
    globalSendCommand('person_reset_user_data', String(personId), JSON.stringify({reset_type: resetType}), null, function(ret){
        $button.prop('disabled', false);
        if (ret && ret.ret === 'success') {
            notify(ret.msg || '초기화 완료', 'success');
            $modal.modal('hide');
            window.globalRequestSearch(null, true);
        } else {
            notify('초기화 실패: ' + ((ret && ret.msg) || '알 수 없는 오류'), 'warning');
        }
    });
});

$(document).on('click', '.btn_delete_person', function(e){
    e.preventDefault();
    var pid = $(this).data('id');
    openMetadataDeleteModal([{kind:'person', id:pid}]);
});

$(document).on('click', '#btn_person_db_clear', function(e){
    e.preventDefault();
    var current_sub = get_current_module_sub();
    var sel_domain = $("#search_domain").val() || (current_sub === 'western' ? 'WESTERN' : 'JAV');
    var domain_label = (sel_domain === 'all') ? '전체' : sel_domain;

    if (!confirm("⚠️ 주의!\n[" + domain_label + "] 도메인의 모든 인물 데이터가 삭제됩니다.\n계속 진행하시겠습니까?")) {
        return;
    }

    globalSendCommand('person_clear', sel_domain, null, null, function(ret){
        if (typeof notify === 'function') notify(ret.msg, ret.ret === 'success' ? 'success' : 'warning');
        if (ret.ret === 'success' || ret.db_committed || ret.uncertain) {
            window.globalRequestSearch(null, true);
        }
    });
});

$(document).on('click', '#btn_db_clear', function(e){
    e.preventDefault();
    var current_sub = get_current_module_sub();
    var list_ctx = get_list_context();
    var category = list_ctx.category || (current_sub === 'western' ? 'WESTERN' : current_sub === 'jav_uncensored' ? 'JAV_UNCEN' : 'JAV_CEN');
    openMetadataClearModal(category);
});

$(document).on('click', '#globalSettingSaveBtn', function(e){
    e.preventDefault();
    var form = $(this).closest('form');
    if (form.length > 0 && typeof form[0].checkValidity === 'function') {
        if (!form[0].checkValidity()) {
            form[0].reportValidity();
            return;
        }
    }
    if (typeof save_setting === 'function') {
        save_setting(e);
        return;
    }
    if (typeof saveSettings === 'function') {
        saveSettings(e);
        return;
    }
    if (typeof form !== 'undefined' && form.length > 0) {
        form.trigger('submit');
    }
});

$(document).off('click', '.custom-dropdown-toggle').on('click', '.custom-dropdown-toggle', function(e){
    e.preventDefault();
    e.stopPropagation();
    var $parent = $(this).closest('.dropdown');
    var isAlreadyOpen = $parent.hasClass('show');
    
    $('.dropdown').removeClass('show').find('.dropdown-menu').removeClass('show');
    
    if (!isAlreadyOpen) {
        $parent.addClass('show').find('.dropdown-menu').addClass('show');
    }
});

$(document).off('mouseenter', '.modal-footer .dropdown').on('mouseenter', '.modal-footer .dropdown', function(){
    var $dropdown = $(this);
    if (modalDropdownHoverTimer) {
        clearTimeout(modalDropdownHoverTimer);
        modalDropdownHoverTimer = null;
    }
    $('.modal-footer .dropdown').not($dropdown).removeClass('show').find('.dropdown-menu').removeClass('show');
    $dropdown.addClass('show').find('.dropdown-menu').addClass('show');
});

$(document).off('mouseleave', '.modal-footer .dropdown').on('mouseleave', '.modal-footer .dropdown', function(){
    var $dropdown = $(this);
    modalDropdownHoverTimer = setTimeout(function(){
        $dropdown.removeClass('show').find('.dropdown-menu').removeClass('show');
    }, 180);
});

$(document).on('click', function(e){
    if (!$(e.target).closest('.dropdown').length) {
        if (modalDropdownHoverTimer) {
            clearTimeout(modalDropdownHoverTimer);
            modalDropdownHoverTimer = null;
        }
        $('.dropdown').removeClass('show').find('.dropdown-menu').removeClass('show');
    }
});

$(document).off('click', '.btn_edit_db').on('click', '.btn_edit_db', function(e){
    e.preventDefault();
    e.stopPropagation();
    var idx = parseInt($(this).data('idx'), 10);
    var row = (current_data && !isNaN(idx) && idx >= 0 && idx < current_data.length) ? current_data[idx] : null;
    if (row) {
        loadAndOpenMovieModal(row.code, row.category, $(this).closest('.modal'));
    } else {
        if (typeof notify === 'function') notify('선택한 행의 데이터를 찾을 수 없습니다.', 'warning');
    }
});

function saveDbEdit($modal, keepOpen, $button) {
    if (dbEditBusy($modal) || $modal.data('imageDetailFailed') || $modal.data('imageWriteUncertain')) return;
    var row = $modal.data('row_data') || {};
    var jd = row.json_data;
    if (typeof jd === 'string') { try { jd = JSON.parse(jd); } catch (err) { jd = {}; } }
    if (!jd || typeof jd !== 'object') jd = {};
    var payload = normalizeDbEditPayload(row, jd, $modal);
    if (!payload.code) {
        if (typeof notify === 'function') notify('저장할 코드가 비어 있습니다.', 'warning');
        return;
    }
    var token = {}, settled = false, replied = false, code = row.code, category = row.category;
    function current() { return itemModalCurrent($modal,row) && row.code === code && row.category === category && $modal.data('dbEditSaveToken') === token; }
    function finish() {
        if (settled) return;
        settled = true;
        if ($modal.data('dbEditSaveToken') === token) {
            $modal.removeData('dbEditSaveToken').data('dbEditSaving',false);
            setModalLoadingState($modal,false,'',$button);
        }
    }
    token.cancel = finish;
    $modal.data('dbEditSaveToken',token).data('dbEditSaving',true);
    $modal.off('hidden.bs.modal.dbEditSave').on('hidden.bs.modal.dbEditSave',function(e) { if (e.target === $modal[0]) finish(); });
    setModalLoadingState($modal,true,'DB에 저장 중...',$button);
    itemImageButtons($modal);
    function received(ret) {
        if (settled || replied) return;
        replied = true;
        if (!current()) { finish(); return; }
        if (!ret || ret.uncertain || ret.cleanup_pending || ret.commit_state === 'unknown' || ret.committed === false) {
            if (typeof notify === 'function') notify('DB 저장 결과를 확인하지 못했습니다. 입력은 유지했습니다. 다시 저장하기 전에 상세 상태를 직접 확인하세요.', 'warning');
            finish(); return;
        }
        if (typeof notify === 'function') notify(ret.msg || 'DB 저장 결과',ret.ret === 'success' ? 'success' : 'warning');
        if (ret.ret !== 'success') { finish(); return; }
        if (keepOpen) reloadDbEditModalData(payload.code,payload.category,$modal,finish);
        else {
            finish();
            $modal.modal('hide');
            window.globalRequestSearch(null,true);
        }
    }
    try {
        return metadataSendCommand('db_edit_save',payload.code,JSON.stringify(payload),null,received).fail(function() {
            if (!replied) received(null);
        });
    } catch (err) { if (!replied) received(null); else finish(); }
}
$(document).on('click', '#btn_save_db_edit, #btn_apply_db_edit', function(e){
    e.preventDefault();
    saveDbEdit($(this).closest('.modal'),this.id === 'btn_apply_db_edit',$(this));
});

$(document).on('click', '#btn_view_db_json', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    var code = $modal.find('#edit_code').val();
    var row = $modal.data('row_data') || (current_data && current_data.find(function(it){ return (it.code || '') === code; })) || {};

    var jd = row.json_data;
    if (typeof jd === 'string') { try { jd = JSON.parse(jd); } catch (err) { jd = {}; } }
    if (!jd || typeof jd !== 'object') jd = {};

    var payload = normalizeDbEditPayload(row, jd, $modal);
    var jsonOutput = JSON.parse(JSON.stringify(payload));
    if (!(jsonOutput.thumb || []).some(function(t) { return t.aspect === 'poster' && t.value; })) {
        var displayLandscape = (jsonOutput.thumb || []).find(function(t) { return t.aspect === 'landscape' && t.value; });
        if (displayLandscape) {
            jsonOutput.thumb = (jsonOutput.thumb || []).concat([Object.assign({}, displayLandscape, {aspect: 'poster'})]);
            jsonOutput.poster_url = displayLandscape.value;
        }
    }
    delete jsonOutput.stored_images;
    var isWestern = (row.category === 'WESTERN' || (typeof sub !== 'undefined' && sub === 'western'));
    var includeMale = (typeof window.western_json_include_male !== 'undefined') ? window.western_json_include_male : false;

    if (isWestern && !includeMale && Array.isArray(jsonOutput.actor)) {
        var femalesOnly = jsonOutput.actor.filter(function(a){
            var g = String(a.gender || '').toLowerCase().trim();
            return g === 'female' || g === 'f' || g === '여' || g === '여성';
        });
        if (femalesOnly.length > 0) {
            jsonOutput.actor = femalesOnly;
        }
    }

    if (Array.isArray(jsonOutput.actor)) {
        jsonOutput.actor.forEach(function(a){
            delete a.gender;
        });
    }

    var formattedJson = JSON.stringify(jsonOutput, null, 2);

    $('#db_json_modal_title').text('[' + (code || 'JSON') + '] 메타데이터 JSON 원본');
    $('#db_json_modal_textarea').val(formattedJson);
    $('#dbJsonViewModal').modal('show');
});

$(document).on('click', '#btn_copy_db_json', function(e){
    e.preventDefault();
    var text = $('#db_json_modal_textarea').val();
    if (!text) return;
    copyTextToClipboard(text, 'JSON 데이터가 클립보드에 복사되었습니다.');
});

function copyTextToClipboard(text, successMsg) {
    if (!text) return;
    var msg = successMsg || '클립보드에 복사되었습니다.';
    if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(function(){
            if (typeof notify === 'function') notify(msg, 'success');
        }).catch(function(){
            fallbackExecCopy(text, msg);
        });
    } else {
        fallbackExecCopy(text, msg);
    }
}

function fallbackExecCopy(text, msg) {
    var tempTextarea = document.createElement('textarea');
    tempTextarea.value = text;
    tempTextarea.style.position = 'fixed';
    tempTextarea.style.left = '-9999px';
    tempTextarea.style.top = '0';
    document.body.appendChild(tempTextarea);
    tempTextarea.focus();
    tempTextarea.select();
    try {
        var successful = document.execCommand('copy');
        if (successful && typeof notify === 'function') {
            notify(msg, 'success');
        }
    } catch (err) {
        if (typeof notify === 'function') notify('클립보드 복사에 실패했습니다.', 'warning');
    }
    document.body.removeChild(tempTextarea);
}

$(document).on('click', '.item-title-clickable', function(e){
    e.preventDefault();
    e.stopPropagation();
    var idx = parseInt($(this).data('idx'), 10);
    var row = (current_data && !isNaN(idx) && idx >= 0 && idx < current_data.length) ? current_data[idx] : null;
    if (row) {
        loadAndOpenMovieModal(row.code, row.category, $(this).closest('.modal'));
    }
});

$(document).on('click', '.badge-copy-code', function(e){
    e.preventDefault();
    e.stopPropagation();
    var code = $(this).attr('data-code') || $(this).text().trim();
    if (!code) return;
    copyTextToClipboard(code, '[' + code + '] 코드가 클립보드에 복사되었습니다.');
});

$(document).off('click', '#edit_poster_url_final, #edit_landscape_url_final').on('click', '#edit_poster_url_final, #edit_landscape_url_final', function(e){
    e.preventDefault();
    var targetUrl = $(this).val().trim();
    if (targetUrl) {
        window.openImageEnlargeModal(targetUrl);
    }
});

// 트레일러 URL 입력값 변경 시 공식 재생 버튼 노출 여부 동적 갱신
$(document).on('input change', '#edit_trailer_url', function(){
    var val = $(this).val().trim();
    var $btn = $(this).closest('.modal').find('#btn_modal_play_trailer');
    if (val && val.indexOf('mode=preview_') === -1) {
        $btn.show();
    } else {
        $btn.hide();
    }
});

$(document).off('click', '#btn_open_meta_info_url').on('click', '#btn_open_meta_info_url', function(e) {
    e.preventDefault();
    var url = $(this).closest('.modal').find('#edit_info_url').val().trim();
    if (url && url.startsWith('http')) {
        window.open(url, '_blank');
    } else {
        if (typeof notify === 'function') notify('유효한 정보 출처 링크가 없습니다.', 'warning');
    }
});

function openVideoPlayerModal(targetUrl, title, videoKind) {
    if (!targetUrl) return;
    resetVideoPointerInput();
    clearVideoKeyFeedback();
    var player = document.getElementById('video_preview_player');
    var $modal = $('#videoPreviewModal');
    var videoLabel = videoKind === 'preview' ? '프리뷰 영상' : '예고편 비디오';
    $('#video_preview_modal_title').text('[' + (title || videoLabel) + '] ' + videoLabel);

    if (player) {
        isVideoAudioRestoring = true;

        var savedVolRaw = localStorage.getItem('video_preview_volume');
        var savedMutedRaw = localStorage.getItem('video_preview_muted');

        var targetVolume = (savedVolRaw !== null && !isNaN(parseFloat(savedVolRaw)))
            ? Math.max(0, Math.min(1, parseFloat(savedVolRaw)))
            : 0.5;
        var targetMuted = (savedMutedRaw === 'true');

        var applyAudioSettings = function() {
            try {
                player.volume = targetVolume;
                player.muted = targetMuted;
            } catch (err) {}
        };

        player.src = targetUrl;
        applyAudioSettings();

        var onMediaReady = function() {
            applyAudioSettings();
            setTimeout(function() {
                isVideoAudioRestoring = false;
            }, 300);
        };

        $(player).off('loadedmetadata.audio_state canplay.audio_state playing.audio_state')
                 .one('loadedmetadata.audio_state canplay.audio_state playing.audio_state', onMediaReady);

        player.load();
        var playPromise = player.play();
        if (playPromise !== undefined) {
            playPromise.then(function() {
                applyAudioSettings();
                setTimeout(function() { isVideoAudioRestoring = false; }, 300);
            }).catch(function() {
                setTimeout(function() { isVideoAudioRestoring = false; }, 300);
            });
        }
    }
    $modal.modal('show');
}

$(document).off('click', '#btn_modal_play_trailer').on('click', '#btn_modal_play_trailer', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    var rawUrl = $modal.find('#edit_trailer_url').val().trim();
    if (!rawUrl) {
        if (typeof notify === 'function') notify('재생할 예고편 비디오 URL이 없습니다.', 'warning');
        return;
    }
    var currentTitle = $modal.find('#edit_title').val() || '예고편 비디오';
    var site = $modal.find('#edit_site').val() || '';
    var playUrl = getDisplayMediaUrl(rawUrl, site, 'video');
    openVideoPlayerModal(playUrl, currentTitle);
});

$(document).off('click', '#btn_modal_create_preview').on('click', '#btn_modal_create_preview', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    var $sourceBar = $modal.find('#div_preview_source_bar');

    $sourceBar.slideToggle(120, function(){
        if ($(this).is(':visible')) {
            $modal.find('#input_preview_source_path').trigger('focus').select();
        }
    });
});

$(document).off('click', '#btn_cancel_preview_source').on('click', '#btn_cancel_preview_source', function(e){
    e.preventDefault();
    $(this).closest('#div_preview_source_bar').slideUp(120);
});

function requestDbEditVideoChange($modal, $button, command, argument) {
    if (!dbEditImageAllowed($modal)) return;
    var row = $modal.data('row_data') || {}, code = row.code, category = row.category || get_list_context().category;
    var replied = false;
    function finish() {
        if ($modal.data('row_data') === row) $modal.data('imageWriteBusy',false);
        var current = $modal.data('row_data');
        if (current && current.code === code && current.category === category) setModalLoadingState($modal,false,'',$button);
    }
    $modal.data('imageWriteBusy',true);
    setModalLoadingState($modal,true,command === 'make_preview_clip' ? '프리뷰 생성 중...' : '영상 삭제 중...',$button);
    itemImageButtons($modal);
    function received(ret) {
        if (replied) return;
        replied = true;
        if ($modal.data('row_data') === row && itemImageWriteConfirmed(ret)) $modal.data('imageWriteUncertain',false);
        if (!itemModalCurrent($modal,row)) { finish(); return; }
        if (itemImageWriteConfirmed(ret)) {
            if (typeof notify === 'function') notify(ret.msg || ret.message || '처리 완료','success');
            reloadDbEditModalData(code,category,$modal,finish);
        } else {
            if (!ret || ret.uncertain || ret.cleanup_pending || ret.commit_state === 'unknown' || ret.committed === false) $modal.data('imageWriteUncertain',true);
            if (typeof notify === 'function') notify(ret && (ret.msg || ret.message) || '처리 결과를 확인하지 못했습니다. 상세 상태를 새로 확인하세요.','warning');
            finish();
        }
    }
    try { return metadataSendCommand(command,code,category,argument,received).fail(function() { received(null); }); }
    catch (err) { received(null); }
}
$(document).off('click', '#btn_confirm_create_preview').on('click', '#btn_confirm_create_preview', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    if (!dbEditImageAllowed($modal)) return;
    var inputVideoPath = $modal.find('#input_preview_source_path').val().trim();
    if (!inputVideoPath) {
        if (typeof notify === 'function') notify('프리뷰를 추출할 원본 동영상 파일의 전체 경로를 입력하세요.', 'warning');
        $modal.find('#input_preview_source_path').trigger('focus');
        return;
    }
    requestDbEditVideoChange($modal,$(this),'make_preview_clip',JSON.stringify({video_path:inputVideoPath}));
});

// 프리뷰 클립 스트림 주소 복사 핸들러
$(document).on('click', '#btn_copy_preview_url', function(e){
    e.preventDefault();
    var url = $(this).closest('.modal').find('#edit_preview_url').val().trim();
    if (!url) {
        if (typeof notify === 'function') notify('복사할 프리뷰 스트림 주소가 없습니다.', 'warning');
        return;
    }
    copyTextToClipboard(url, '프리뷰 재생 주소가 클립보드에 복사되었습니다.');
});

$(document).off('click', '#btn_modal_play_preview').on('click', '#btn_modal_play_preview', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    var streamUrl = $modal.find('#edit_preview_url').val().trim();

    if (!streamUrl) {
        if (typeof notify === 'function') notify('등록된 프리뷰 클립 주소가 없습니다.', 'warning');
        return;
    }

    var currentTitle = $modal.find('#edit_title').val() || '프리뷰 영상';
    openVideoPlayerModal(streamUrl, '[프리뷰] ' + currentTitle);
});

$(document).on('click', '#btn_modal_play_saved_trailer', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    var url = $modal.find('#edit_saved_trailer_url').val();
    if (url) openVideoPlayerModal(url, '저장된 트레일러');
});

$(document).off('click', '.btn-delete-stored-video').on('click', '.btn-delete-stored-video', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    if (!dbEditImageAllowed($modal)) return;
    var videoType = $(this).data('video-type');
    if (!confirm('선택한 ' + (videoType === 'trailer' ? '트레일러' : '프리뷰') + ' 영상 파일과 메타 정보를 삭제하시겠습니까?')) return;
    requestDbEditVideoChange($modal,$(this),'delete_preview_clip',videoType);
});

$(document).on('click', '.btn-play-trailer-modal', function(e){
    e.preventDefault();
    e.stopPropagation();
    var targetUrl = $(this).attr('data-url');
    var rawTitle = $(this).attr('data-title');
    var title = rawTitle ? decodeURIComponent(rawTitle) : '예고편 비디오 미리보기';
    openVideoPlayerModal(targetUrl, title, $(this).attr('data-video-kind'));
});

document.addEventListener('volumechange', function(e){
    if (isVideoAudioRestoring) return;
    var player = e.target;
    if (!player || player.id !== 'video_preview_player') return;
    if (player.readyState === 0) return;
    if (!$('#videoPreviewModal').hasClass('show')) return;

    try {
        localStorage.setItem('video_preview_volume', player.volume.toString());
        localStorage.setItem('video_preview_muted', player.muted ? 'true' : 'false');
    } catch(err){}
}, true);

// 타임라인 슬라이더나 뮤트 클릭/드래그 후 네이티브 컨트롤 포커스를 해제하고 모달로 포커스 복원
$(document).on('mouseup pointerup touchend', '#videoPreviewModal video, #videoPreviewModal .modal-body', function(){
    setTimeout(function(){
        if (videoControlsTimer !== null || (videoPointerDrag && videoPointerDrag.active)) return;
        var player = document.getElementById('video_preview_player');
        if (player && document.activeElement === player) {
            player.blur();
        }
        $('#videoPreviewModal').trigger('focus');
    }, 60);
});

// 탐색(seek) 완료 시 포커스를 모달로 복귀시켜 ESC 및 단축키 동작 보장
document.addEventListener('seeked', function(e){
    if (e.target && e.target.id === 'video_preview_player') {
        setTimeout(function(){
            if (videoControlsTimer !== null || (videoPointerDrag && videoPointerDrag.active)) return;
            if (document.activeElement === e.target) {
                e.target.blur();
            }
            $('#videoPreviewModal').trigger('focus');
        }, 60);
    }
}, true);

var videoKeyFeedbackTimer = null;
var videoControlsTimer = null;

function clearVideoKeyFeedback() {
    clearTimeout(videoKeyFeedbackTimer);
    videoKeyFeedbackTimer = null;
    clearTimeout(videoControlsTimer);
    videoControlsTimer = null;
    var feedback = document.getElementById('video_key_feedback');
    if (feedback) {
        feedback.classList.remove('visible');
        feedback.textContent = '';
    }
}

function revealVideoControls(player) {
    clearTimeout(videoControlsTimer);
    // Native controls reveal themselves on focus. Refresh focus for repeated
    // keys so the browser also restarts its controls auto-hide timer.
    if (document.activeElement === player) player.blur();
    player.focus({preventScroll: true});
    videoControlsTimer = setTimeout(function() {
        videoControlsTimer = null;
        if (videoPointerDrag && videoPointerDrag.active) return;
        if (document.activeElement === player && $('#videoPreviewModal').hasClass('show')) {
            player.blur();
            $('#videoPreviewModal').trigger('focus');
        }
    }, 2500);
}

function showVideoKeyFeedback(message) {
    var feedback = document.getElementById('video_key_feedback');
    if (!feedback || !$('#videoPreviewModal').hasClass('show')) return;
    clearTimeout(videoKeyFeedbackTimer);
    feedback.textContent = message;
    feedback.classList.add('visible');
    videoKeyFeedbackTimer = setTimeout(function() {
        feedback.classList.remove('visible');
        videoKeyFeedbackTimer = null;
    }, 900);
}

// Mouse-only fine controls; native controls keep the bottom 70px of the video.
var videoPointerDrag = null;
var videoWheelInput = {axis: null, amount: 0, timer: null, last: 0};
var videoDragClickUntil = 0;

function isTopVideoPlayer(player) {
    var modal = document.getElementById('videoPreviewModal');
    return player && player.id === 'video_preview_player' && modal && modal.contains(player) &&
        $(modal).hasClass('show') && (typeof activeModalStack === 'undefined' || !activeModalStack.length ||
        activeModalStack[activeModalStack.length - 1] === modal);
}

function isVideoPicturePoint(player, e) {
    if (!isTopVideoPlayer(player) || e.target !== player || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
    var rect = player.getBoundingClientRect();
    if (!(player.videoWidth > 0 && player.videoHeight > 0)) return false;
    var scale = Math.min(rect.width / player.videoWidth, rect.height / player.videoHeight);
    var width = player.videoWidth * scale, height = player.videoHeight * scale;
    var left = rect.left + (rect.width - width) / 2, top = rect.top + (rect.height - height) / 2;
    return e.clientX >= left && e.clientX <= left + width && e.clientY >= top &&
        e.clientY < Math.min(top + height, rect.bottom - 70);
}

function canSeekVideo(player) {
    return Number.isFinite(player.duration) && player.duration > 0 && Number.isFinite(player.currentTime);
}

function showVideoPointerSeek(target, before) {
    var ticks = Math.round(target * 10);
    var label = String(Math.floor(ticks / 600) % 60).padStart(2, '0') + ':' +
        ((ticks % 600) / 10).toFixed(1).padStart(4, '0');
    if (ticks >= 36000) label = String(Math.floor(ticks / 36000)).padStart(2, '0') + ':' + label;
    var delta = target - before;
    showVideoKeyFeedback(label + ' (' + (delta >= 0 ? '+' : '') + delta.toFixed(1) + '초)');
}

function resetVideoWheelInput() {
    clearTimeout(videoWheelInput.timer);
    videoWheelInput = {axis: null, amount: 0, timer: null, last: 0};
}

function resetVideoPointerInput() {
    var drag = videoPointerDrag;
    videoPointerDrag = null;
    videoDragClickUntil = 0;
    resetVideoWheelInput();
    if (drag) {
        clearTimeout(drag.timer);
        if (drag.player.hasPointerCapture(drag.id)) drag.player.releasePointerCapture(drag.id);
        clearVideoKeyFeedback();
    }
}

document.addEventListener('wheel', function(e) {
    var player = e.target;
    if (!isVideoPicturePoint(player, e) || videoPointerDrag) return;
    var axis = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? 'x' : 'y';
    var delta = axis === 'x' ? e.deltaX : e.deltaY;
    if (!Number.isFinite(delta) || delta === 0 || (axis === 'x' && !canSeekVideo(player))) return;
    if (axis === 'y' && ((delta > 0 && player.volume <= 0) ||
            (delta < 0 && player.volume >= 1 && !player.muted))) return;
    if (axis === 'x' && ((delta > 0 && player.currentTime <= 0) ||
            (delta < 0 && player.currentTime >= player.duration))) return;
    var now = Date.now();
    if (videoWheelInput.axis !== axis || now - videoWheelInput.last > 180) resetVideoWheelInput();
    videoWheelInput.axis = axis;
    videoWheelInput.last = now;
    // One detent: 100 pixels, 3 lines, or one page. Cap a burst at 3 units.
    var pixels = delta * (e.deltaMode === 1 ? 100 / 3 : e.deltaMode === 2 ? 100 : 1);
    videoWheelInput.amount = Math.max(-300, Math.min(300, videoWheelInput.amount + pixels));
    e.preventDefault();
    if (videoWheelInput.timer !== null || Math.abs(videoWheelInput.amount) < 100) return;
    videoWheelInput.timer = setTimeout(function() {
        videoWheelInput.timer = null;
        var steps = Math.trunc(videoWheelInput.amount / 100);
        videoWheelInput.amount -= steps * 100;
        if (!isTopVideoPlayer(player) || document.hidden || !steps) return;
        revealVideoControls(player);
        if (axis === 'x') {
            if (!canSeekVideo(player)) return;
            var before = player.currentTime;
            player.currentTime = Math.max(0, Math.min(player.duration, before - steps));
            showVideoPointerSeek(player.currentTime, before);
        } else {
            player.volume = Math.max(0, Math.min(1, Math.round((player.volume - steps * 0.05) * 100) / 100));
            if (steps < 0 && player.volume > 0) player.muted = false;
            showVideoKeyFeedback('볼륨 ' + Math.round(player.volume * 100) + '%' + (player.muted ? ' (음소거)' : ''));
        }
    }, 80);
}, {capture: true, passive: false});

document.addEventListener('pointerdown', function(e) {
    var player = e.target;
    if (e.pointerType !== 'mouse' || e.button !== 0 || !isVideoPicturePoint(player, e) || !canSeekVideo(player)) return;
    resetVideoPointerInput();
    videoPointerDrag = {player: player, id: e.pointerId, x: e.clientX, y: e.clientY,
        before: player.currentTime, target: player.currentTime, active: false, timer: null};
}, true);

document.addEventListener('pointermove', function(e) {
    var drag = videoPointerDrag;
    if (!drag || e.pointerId !== drag.id) return;
    if (!(e.buttons & 1) || !isTopVideoPlayer(drag.player) || !canSeekVideo(drag.player) ||
            e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) { resetVideoPointerInput(); return; }
    var dx = e.clientX - drag.x;
    if (!drag.active) {
        if (Math.abs(dx) < 8 || Math.abs(dx) <= Math.abs(e.clientY - drag.y)) return;
        drag.active = true;
        drag.player.setPointerCapture(drag.id);
        revealVideoControls(drag.player);
    }
    e.preventDefault();
    drag.target = Math.max(0, Math.min(drag.player.duration, drag.before + dx / 10));
    showVideoPointerSeek(drag.target, drag.before);
    clearTimeout(videoKeyFeedbackTimer);
    videoKeyFeedbackTimer = null;
    if (drag.timer === null) {
        drag.timer = setTimeout(function() {
            drag.timer = null;
            if (videoPointerDrag !== drag) return;
            if (!isTopVideoPlayer(drag.player) || !canSeekVideo(drag.player)) {
                resetVideoPointerInput(); return;
            }
            var target = Math.max(0, Math.min(drag.player.duration, drag.target));
            if (drag.player.currentTime !== target) drag.player.currentTime = target;
        }, 60);
    }
}, true);

document.addEventListener('pointerup', function(e) {
    var drag = videoPointerDrag;
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.active || e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey ||
            !isTopVideoPlayer(drag.player) || !canSeekVideo(drag.player)) {
        resetVideoPointerInput(); return;
    }
    var target = Math.max(0, Math.min(drag.player.duration, drag.before + (e.clientX - drag.x) / 10));
    clearTimeout(drag.timer);
    videoPointerDrag = null;
    if (drag.player.hasPointerCapture(drag.id)) drag.player.releasePointerCapture(drag.id);
    videoDragClickUntil = Date.now() + 400;
    e.preventDefault();
    if (drag.player.currentTime !== target) drag.player.currentTime = target;
    revealVideoControls(drag.player);
    showVideoPointerSeek(target, drag.before);
}, true);

document.addEventListener('click', function(e) {
    if (e.target && e.target.id === 'video_preview_player' && Date.now() < videoDragClickUntil) {
        videoDragClickUntil = 0;
        e.preventDefault();
        e.stopImmediatePropagation();
    }
}, true);

['pointercancel', 'lostpointercapture'].forEach(function(name) {
    document.addEventListener(name, function(e) {
        if (videoPointerDrag && e.pointerId === videoPointerDrag.id) resetVideoPointerInput();
    }, true);
});
document.addEventListener('loadstart', function(e) {
    if (e.target && e.target.id === 'video_preview_player') resetVideoPointerInput();
}, true);
document.addEventListener('visibilitychange', function() {
    if (document.hidden) resetVideoPointerInput();
});
window.addEventListener('blur', resetVideoPointerInput);
$(document).on('hide.bs.modal', '#videoPreviewModal', resetVideoPointerInput);

// 재생 모달 단축키: 스페이스 재생/정지, 좌우 5초 탐색, 상하 볼륨 5% 조절
// Capture before native video controls consume arrows and apply their own steps.
document.addEventListener('keydown', function(e){
    var modal = document.getElementById('videoPreviewModal');
    if (!modal || !modal.contains(e.target) || !$(modal).hasClass('show') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (typeof activeModalStack !== 'undefined' && activeModalStack.length && activeModalStack[activeModalStack.length - 1] !== modal) return;
    var active = document.activeElement;
    if (active && (active.isContentEditable || /^(input|textarea|select)$/i.test(active.tagName))) return;
    var key = e.key || ({32: ' ', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown'})[e.keyCode];
    if ([' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].indexOf(key) === -1) return;
    var player = document.getElementById('video_preview_player');
    if (!player) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    revealVideoControls(player);
    if (key === ' ') {
        if (player.paused) {
            var playAttempt = player.play();
            if (playAttempt && typeof playAttempt.then === 'function') {
                playAttempt.then(function() {
                    if (!player.paused) showVideoKeyFeedback('재생');
                }).catch(function(err) {
                    if (err.name !== 'AbortError') showVideoKeyFeedback('재생할 수 없습니다');
                });
            } else {
                showVideoKeyFeedback('재생');
            }
        } else {
            player.pause();
            showVideoKeyFeedback('일시정지');
        }
    } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
        if (Number.isFinite(player.duration) && player.duration > 0 && Number.isFinite(player.currentTime)) {
            var beforeSeek = player.currentTime;
            player.currentTime = Math.max(0, Math.min(player.duration, player.currentTime + (key === 'ArrowRight' ? 5 : -5)));
            var seekDelta = Math.round((player.currentTime - beforeSeek) * 10) / 10;
            var positionSeconds = Math.floor(player.currentTime);
            var positionLabel = String(Math.floor(positionSeconds / 60) % 60).padStart(2, '0') + ':' + String(positionSeconds % 60).padStart(2, '0');
            if (positionSeconds >= 3600) {
                positionLabel = String(Math.floor(positionSeconds / 3600)).padStart(2, '0') + ':' + positionLabel;
            }
            showVideoKeyFeedback(positionLabel + ' (' + (seekDelta >= 0 ? '+' : '') + seekDelta + ')');
        } else {
            showVideoKeyFeedback('영상 탐색 준비 중');
        }
    } else {
        player.volume = Math.max(0, Math.min(1, Math.round((player.volume + (key === 'ArrowUp' ? 0.05 : -0.05)) * 100) / 100));
        if (key === 'ArrowUp' && player.volume > 0) player.muted = false;
        showVideoKeyFeedback('볼륨 ' + Math.round(player.volume * 100) + '%' + (player.muted ? ' (음소거)' : ''));
    }
}, true);

$(document).on('hidden.bs.modal', '#videoPreviewModal', function(){
    resetVideoPointerInput();
    clearVideoKeyFeedback();
    var player = document.getElementById('video_preview_player');
    if (player) {
        isVideoAudioRestoring = true;
        player.pause();
        player.removeAttribute('src');
        player.load();
        setTimeout(function() {
            isVideoAudioRestoring = false;
        }, 100);
    }
});

$(document).off('click', '#btn_preview_prev').on('click', '#btn_preview_prev', function(e){
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    var $modal = $(this).closest('.modal');
    var images = $modal.data('preview_images') || [];
    var idx = ($modal.data('preview_idx') !== undefined) ? parseInt($modal.data('preview_idx'), 10) : 0;
    if (images.length <= 1) return;
    idx = (idx - 1 + images.length) % images.length;
    $modal.data('preview_idx', idx);
    update_modal_image_preview($modal);
});

$(document).off('click', '#btn_preview_next').on('click', '#btn_preview_next', function(e){
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    var $modal = $(this).closest('.modal');
    var images = $modal.data('preview_images') || [];
    var idx = ($modal.data('preview_idx') !== undefined) ? parseInt($modal.data('preview_idx'), 10) : 0;
    if (images.length <= 1) return;
    idx = (idx + 1) % images.length;
    $modal.data('preview_idx', idx);
    update_modal_image_preview($modal);
});

$(document).on('click', '#btn_open_actor_search_modal', function(e){
    e.preventDefault();
    var $callingModal = $(this).closest('.modal');
    $('#actorSearchModal').data('calling_modal', $callingModal);

    $('#actor_search_kw').val('');
    $('#actor_search_results_tbody').html('<tr><td colspan="4" class="text-center text-muted py-4">배우 이름이나 품번을 입력하여 검색하세요.</td></tr>');
    $('#actorSearchModal').modal('show');
});

$(document).on('shown.bs.modal', '#actorSearchModal', function() {
    $('#actor_search_kw').trigger('focus').select();
});

$(document).on('mouseenter', '.actor-search-thumb-hover', function() {
    var src = $(this).attr('data-src') || $(this).attr('src');
    if (!src) return;

    var $preview = $('#actor_hover_preview');
    if ($preview.length === 0) {
        $('body').append('<div id="actor_hover_preview"><img src="" alt="Actor Preview"></div>');
        $preview = $('#actor_hover_preview');
    }

    $preview.find('img').attr('src', src);

    var rect = this.getBoundingClientRect();
    var previewW = 180;
    var previewH = 240;
    var left = rect.right + 12;
    if (left + previewW > window.innerWidth - 12) {
        left = rect.left - previewW - 12;
    }

    var top = rect.top - 20;
    top = Math.max(12, Math.min(window.innerHeight - previewH - 12, top));

    $preview.css({
        top: top + 'px',
        left: left + 'px'
    }).stop(true, true).fadeIn(120);
});

$(document).on('mouseleave', '.actor-search-thumb-hover', function() {
    $('#actor_hover_preview').stop(true, true).fadeOut(100);
});

$(document).on('scroll', '#actorSearchModal .table-responsive', function() {
    $('#actor_hover_preview').hide();
});
$(document).on('hidden.bs.modal', '#actorSearchModal', function() {
    $('#actor_hover_preview').hide();
});

$(document).on('keydown', '#actor_search_kw', function(e){
    if (e.key === 'Enter') {
        e.preventDefault();
        $('#btn_perform_actor_search').trigger('click');
    }
});

var current_searched_actors_raw = [];
var current_search_keyword = '';

function getActorMatchScore(actor, kw) {
    var target = kw.toLowerCase().trim();
    if (!target) return 0;

    var name_org = (actor.name_org || '').toLowerCase().trim();
    var name_ko = (actor.name_ko || '').toLowerCase().trim();
    var name_en = (actor.name_en || '').toLowerCase().trim();
    var other = (actor.other_names || '').toLowerCase().trim();
    var idx = (actor.person_idx || '').toLowerCase().trim();

    var raw_target_num = target.replace(/^(pa|ps|pt)/i, '');
    var raw_idx_num = idx.replace(/^(pa|ps|pt)/i, '');

    if (idx === target || (raw_target_num && raw_target_num === raw_idx_num && raw_target_num.length >= 2)) {
        return 200;
    }
    if (name_org === target || name_ko === target) return 100;
    if (name_en === target) return 90;
    if (idx && (idx.indexOf(target) === 0 || (raw_target_num && raw_idx_num.indexOf(raw_target_num) === 0))) {
        var lenDiff = Math.abs(idx.length - target.length);
        return Math.max(110, 150 - (lenDiff * 8));
    }
    if (name_org.indexOf(target) === 0 || name_ko.indexOf(target) === 0) return 80;
    if (name_org.indexOf(target) !== -1 || name_ko.indexOf(target) !== -1) return 60;
    if (idx && idx.indexOf(target) !== -1) return 50;
    if (name_en.indexOf(target) !== -1 || other.indexOf(target) !== -1) return 40;

    return 10;
}

function render_sorted_actor_search_results() {
    if (!current_searched_actors_raw || current_searched_actors_raw.length === 0) {
        $('#actor_search_results_tbody').html('<tr><td colspan="4" class="text-center text-muted py-4">검색 결과가 없습니다.</td></tr>');
        return;
    }

    var sort_mode = $('#actor_search_sort').val() || 'match';
    var list = current_searched_actors_raw.slice();

    if (sort_mode === 'match') {
        list.sort(function(a, b){
            var scoreA = getActorMatchScore(a, current_search_keyword);
            var scoreB = getActorMatchScore(b, current_search_keyword);
            if (scoreB !== scoreA) {
                return scoreB - scoreA;
            }
            var numA = parseInt((a.person_idx || '').replace(/[^0-9]/g, ''), 10) || 0;
            var numB = parseInt((b.person_idx || '').replace(/[^0-9]/g, ''), 10) || 0;
            if (numA !== numB) {
                return numA - numB;
            }
            return (a.name_ko || a.name_org || '').localeCompare(b.name_ko || b.name_org || '');
        });
    } else if (sort_mode === 'id_asc') {
        list.sort(function(a, b){
            var numA = parseInt((a.person_idx || '').replace(/[^0-9]/g, ''), 10) || 0;
            var numB = parseInt((b.person_idx || '').replace(/[^0-9]/g, ''), 10) || 0;
            return numA - numB;
        });
    } else if (sort_mode === 'id_desc') {
        list.sort(function(a, b){
            var numA = parseInt((a.person_idx || '').replace(/[^0-9]/g, ''), 10) || 0;
            var numB = parseInt((b.person_idx || '').replace(/[^0-9]/g, ''), 10) || 0;
            return numB - numA;
        });
    } else if (sort_mode === 'name_asc') {
        list.sort(function(a, b){ return (a.name_ko || a.name_org || '').localeCompare(b.name_ko || b.name_org || ''); });
    } else if (sort_mode === 'name_desc') {
        list.sort(function(a, b){ return (b.name_ko || b.name_org || '').localeCompare(a.name_ko || a.name_org || ''); });
    }

    var str = '';
    for (var i = 0; i < list.length; i++) {
        var a = list[i];
        var img_tag = a.thumb
            ? '<img src="' + a.thumb + '" class="enlarge-person-photo shadow-sm rounded actor-search-thumb-hover" data-src="' + a.thumb + '" style="height: 60px; width: 60px; object-fit: cover; cursor: zoom-in;" title="클릭하여 크게 보기">'
            : '<div class="d-flex align-items-center justify-content-center rounded text-muted small" style="height: 60px; width: 60px; background: #2b3035;">No Img</div>';

        var code_badge = a.person_idx ? '<span class="badge badge-info mr-1">' + a.person_idx + '</span>' : '';
        var display_name = a.name_ko || a.name_org || '-';
        var sub_info = (a.name_org && a.name_org !== display_name) ? a.name_org : '';
        if (a.name_en && a.name_en !== display_name && a.name_en !== a.name_org) {
            sub_info += (sub_info ? ' (' + a.name_en + ')' : a.name_en);
        }
        if (!sub_info) sub_info = '-';
        if (a.other_names) sub_info += '<div class="text-muted small mt-1">별칭: ' + a.other_names + '</div>';

        str += '<tr>';
        str += '  <td class="text-center align-middle" style="width: 80px;">' + img_tag + '</td>';
        str += '  <td class="align-middle">' + code_badge + '<strong style="font-size: 1.05em;">' + display_name + '</strong></td>';
        str += '  <td class="align-middle text-muted">' + sub_info + '</td>';
        str += '  <td class="text-center align-middle" style="width: 90px;"><button type="button" class="btn btn-sm btn-outline-success font-weight-bold btn_select_actor" data-actor=\'' + JSON.stringify(a).replace(/'/g, "&apos;") + '\'>선택</button></td>';
        str += '</tr>';
    }
    $('#actorSearchResultsTbody, #actor_search_results_tbody').html(str);
}

$(document).on('change', '#actor_search_sort', function(){
    render_sorted_actor_search_results();
});

$(document).on('click', '#btn_perform_actor_search', function(e){
    e.preventDefault();
    var kw = $('#actor_search_kw').val().trim();
    if (!kw) { if (typeof notify === 'function') notify('검색할 배우 이름을 입력하세요.', 'warning'); return; }
    
    current_search_keyword = kw;
    var current_sub = get_current_module_sub();
    var domain = (current_sub === 'western') ? 'WESTERN' : 'JAV';
    
    var search_options = {
        include_aliases: $('#actor_search_include_aliases').is(':checked')
    };

    $('#actor_search_results_tbody').html('<tr><td colspan="4" class="text-center text-info py-4">검색 중...</td></tr>');
    
    globalSendCommand('person_search', kw, domain, JSON.stringify(search_options), function(ret){
        if (ret.ret === 'success') {
            current_searched_actors_raw = ret.data || [];
            render_sorted_actor_search_results();
        } else {
            $('#actor_search_results_tbody').html('<tr><td colspan="4" class="text-center text-danger py-4">검색 실패: ' + (ret.msg || 'unknown') + '</td></tr>');
        }
    });
});

$(document).on('click', '.btn_select_actor', function(e){
    e.preventDefault();
    var actor_data = $(this).data('actor');
    if (typeof actor_data === 'string') {
        try { actor_data = JSON.parse(actor_data); } catch (err) {}
    }
    if (!actor_data) return;

    var $callingModal = $('#actorSearchModal').data('calling_modal') || $('#dbEditModal');
    if (dbEditBusy($callingModal)) return;
    var actorsList = $callingModal.data('edit_actors') || [];

    var exists = actorsList.some(function(a){
        return (a.name_org && a.name_org === actor_data.name_org) || 
               (a.name_ko && a.name_ko === actor_data.name_ko) ||
               (a.actor_idx && a.actor_idx === actor_data.person_idx);
    });
    if (exists) { if (typeof notify === 'function') notify('이미 추가된 배우입니다.', 'warning'); return; }

    var newActor = {
        name_org: actor_data.name_org || '',
        name_ko: actor_data.name_ko || '',
        name_en: actor_data.name_en || '',
        thumb: actor_data.thumb || '',
        actor_idx: actor_data.person_idx || '',
        gender: (actor_data.extra_info && actor_data.extra_info.gender) || actor_data.gender || '',
        role: '출연'
    };
    actorsList.push(newActor);
    $callingModal.data('edit_actors', actorsList);

    var overrides = $callingModal.data('actor_overrides') || { included: [], excluded: [] };
    if (!Array.isArray(overrides.included)) overrides.included = [];
    if (!Array.isArray(overrides.excluded)) overrides.excluded = [];

    // 제외 목록에 있었다면 제거 (복원 효과)
    overrides.excluded = overrides.excluded.filter(function(exc){
        return !( (newActor.actor_idx && exc.actor_idx === newActor.actor_idx) || (newActor.name_org && exc.name_org === newActor.name_org) );
    });
    // 포함 목록에 추가 (수동 지정)
    var alreadyInc = overrides.included.some(function(inc){
        return (newActor.actor_idx && inc.actor_idx === newActor.actor_idx) || (newActor.name_org && inc.name_org === newActor.name_org);
    });
    if (!alreadyInc) {
        overrides.included.push(JSON.parse(JSON.stringify(newActor)));
    }
    $callingModal.data('actor_overrides', overrides);

    setDbEditDirty($callingModal,true);
    render_actor_badges($callingModal);

    var added_name_log = actor_data.name_ko || actor_data.name_org || actor_data.name_en;
    if (typeof notify === 'function') notify('[' + added_name_log + '] 배우가 추가되었습니다.', 'success');
    $('#actorSearchModal').modal('hide');
});

$(document).on('click', '.btn_remove_actor', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    if (dbEditBusy($modal)) return;
    var actorsList = $modal.data('edit_actors') || [];
    var idx = parseInt($(this).data('idx'), 10);
    if (!isNaN(idx) && idx >= 0 && idx < actorsList.length) {
        var removed = actorsList.splice(idx, 1)[0];
        $modal.data('edit_actors', actorsList);

        var overrides = $modal.data('actor_overrides') || { included: [], excluded: [] };
        if (!Array.isArray(overrides.included)) overrides.included = [];
        if (!Array.isArray(overrides.excluded)) overrides.excluded = [];

        overrides.included = overrides.included.filter(function(inc){
            return !( (removed.actor_idx && inc.actor_idx === removed.actor_idx) || (removed.name_org && inc.name_org === removed.name_org) );
        });

        // initial_actors에 있었던 배우만 excluded에 기록 (추가 직후 바로 삭제한 배우는 제외 기록 미생성)
        var initialActors = $modal.data('initial_actors') || [];
        var wasInInitial = initialActors.some(function(initA){
            return (removed.actor_idx && initA.actor_idx === removed.actor_idx) || (removed.name_org && initA.name_org === removed.name_org);
        });

        if (wasInInitial) {
            var alreadyExc = overrides.excluded.some(function(exc){
                return (removed.actor_idx && exc.actor_idx === removed.actor_idx) || (removed.name_org && exc.name_org === removed.name_org);
            });
            if (!alreadyExc) {
                overrides.excluded.push({
                    actor_idx: removed.actor_idx || '',
                    name_org: removed.name_org || '',
                    name_ko: removed.name_ko || '',
                    domain: (removed.extra_info && removed.extra_info.domain) || ''
                });
            }
        }

        $modal.data('actor_overrides', overrides);
        setDbEditDirty($modal,true);
        render_actor_badges($modal);
    }
});

$(document).on('click', '.btn_restore_actor', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    if (dbEditBusy($modal)) return;
    var overrides = $modal.data('actor_overrides') || { included: [], excluded: [] };
    var excIdx = parseInt($(this).data('exc-idx'), 10);
    if (!isNaN(excIdx) && excIdx >= 0 && excIdx < overrides.excluded.length) {
        var restoredExc = overrides.excluded.splice(excIdx, 1)[0];
        $modal.data('actor_overrides', overrides);

        var initialActors = $modal.data('initial_actors') || [];
        var matchedInit = initialActors.find(function(initA){
            return (restoredExc.actor_idx && initA.actor_idx === restoredExc.actor_idx) || (restoredExc.name_org && initA.name_org === restoredExc.name_org);
        });
        if (matchedInit) {
            var actorsList = $modal.data('edit_actors') || [];
            var alreadyInList = actorsList.some(function(a){
                return (matchedInit.actor_idx && a.actor_idx === matchedInit.actor_idx) || (matchedInit.name_org && a.name_org === matchedInit.name_org);
            });
            if (!alreadyInList) {
                actorsList.push(JSON.parse(JSON.stringify(matchedInit)));
                $modal.data('edit_actors', actorsList);
            }
        }
        setDbEditDirty($modal, true);
        render_actor_badges($modal);
    }
});

$(document).on('click', '.btn_release_actor_protection', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    if (dbEditBusy($modal)) return;
    var actorsList = $modal.data('edit_actors') || [];
    var idx = parseInt($(this).data('idx'), 10);
    if (!isNaN(idx) && idx >= 0 && idx < actorsList.length) {
        var targetActor = actorsList[idx];
        var overrides = $modal.data('actor_overrides') || { included: [], excluded: [] };
        if (Array.isArray(overrides.included)) {
            overrides.included = overrides.included.filter(function(inc){
                return !( (targetActor.actor_idx && inc.actor_idx === targetActor.actor_idx) || (targetActor.name_org && inc.name_org === targetActor.name_org) );
            });
        }
        $modal.data('actor_overrides', overrides);
        setDbEditDirty($modal, true);
        render_actor_badges($modal);
        if (typeof notify === 'function') notify('배우 수동 보호가 해제되었습니다 (다음 사이트 갱신 시 자동 관리).', 'info');
    }
});

// Explicit menu actions apply only to this request and never change shared settings.
function notifyImageMediaResult(ret, fallback) {
    var text = ret.msg || fallback;
    [ret.media_summary, ret.media_warning].forEach(function(detail) {
        if (detail && text.indexOf(detail) === -1) text += '\n' + detail;
    });
    var success = ret.ret === 'success' && !ret.media_warning && !ret.cleanup_pending && !ret.uncertain &&
        (!ret.media_status || ret.media_status === 'complete');
    if (typeof notify === 'function') notify(text, success ? 'success' : 'warning');
}

function requestImageMediaRefresh(code, category, action, callback) {
    var settled = false;
    function done(ret) {
        if (settled) return;
        settled = true;
        callback(ret && typeof ret === 'object' && typeof ret.ret === 'string' ? ret : {ret:'error',uncertain:true,msg:'동기화 응답을 받지 못했습니다. 저장 상태를 새로 확인하세요.'});
    }
    try {
        return metadataSendCommand('db_refresh_image_only', String(code), category, action === 'replace' ? 'replace' : 'reuse', done).fail(function() { done(null); });
    } catch (err) { done(null); }
}

$(document).off('click', '.btn_refresh_image_only').on('click', '.btn_refresh_image_only', function(e){
    e.preventDefault();
    var $dropdown = $(this).closest('.dropdown');
    $dropdown.removeClass('show').find('.dropdown-menu').removeClass('show');

    var code = $(this).attr('data-code') || $(this).data('code');
    if (!code) return;
    var cat = $(this).attr('data-category') || $(this).data('category') || '';
    var mediaAction = $(this).attr('data-media-action') === 'replace' ? 'replace' : 'reuse';
    var operationLabel = mediaAction === 'replace' ? '재처리' : '동기화';
    if (typeof notify === 'function') notify('[' + code + '] 이미지/미디어 ' + operationLabel + '를 요청합니다...', 'info');

    requestImageMediaRefresh(code, cat, mediaAction, function(ret){
        notifyImageMediaResult(ret, operationLabel + ' 완료');
        if (ret.ret === 'success' || ret.is_updated || ret.uncertain) {
            window.globalRequestSearch(null, true);
        }
    });
});

$(document).on('click', '.btn_modal_refresh_image_only', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    var $dropdown = $(this).closest('.dropdown');
    var $toggleBtn = $dropdown.find('.custom-dropdown-toggle');
    $dropdown.removeClass('show').find('.dropdown-menu').removeClass('show');

    var code = $modal.find('#edit_code').val();
    if (!code || !dbEditImageAllowed($modal)) return;
    var row = $modal.data('row_data') || {};
    var cat = row.category || get_list_context().category || '';
    var mediaAction = $(this).attr('data-media-action') === 'replace' ? 'replace' : 'reuse';
    var operationLabel = mediaAction === 'replace' ? '재처리' : '동기화';
    if (typeof notify === 'function') notify('[' + code + '] 이미지/미디어 ' + operationLabel + '를 요청합니다...', 'info');

    $modal.data('imageWriteBusy',true);
    itemImageButtons($modal);
    setModalLoadingState($modal, true, '이미지 및 미디어 ' + operationLabel + ' 중...', $toggleBtn);

    requestImageMediaRefresh(code, cat, mediaAction, function(ret){
        if ($modal.data('row_data') === row && (ret.uncertain || ret.cleanup_pending || ret.commit_state === 'unknown')) $modal.data('imageWriteUncertain',true);
        else if ($modal.data('row_data') === row && itemImageWriteConfirmed(ret)) $modal.data('imageWriteUncertain',false);
        if (!itemModalCurrent($modal,row)) {
            if ($modal.data('row_data') === row) { $modal.data('imageWriteBusy',false); setModalLoadingState($modal,false,'',$toggleBtn); }
            return;
        }
        notifyImageMediaResult(ret, operationLabel + ' 완료');
        if (itemImageWriteConfirmed(ret)) {
            refreshItemImageDisplayCache(ret.data);
            reloadDbEditModalData(code,cat,$modal,function() {
                if ($modal.data('row_data') === row) $modal.data('imageWriteBusy',false);
                if ($modal.data('row_data') === row || $modal.data('row_data') && $modal.data('row_data').code === code && $modal.data('row_data').category === cat) setModalLoadingState($modal,false,'',$toggleBtn);
            },true);
        } else {
            $modal.data('imageWriteBusy',false);
            setModalLoadingState($modal,false,'',$toggleBtn);
        }
    });
});

$(document).off('click', '.btn_refresh_in_place').on('click', '.btn_refresh_in_place', function(e){
    e.preventDefault();
    var $dropdown = $(this).closest('.dropdown');
    $dropdown.removeClass('show').find('.dropdown-menu').removeClass('show');

    var code = $(this).attr('data-code') || $(this).data('code');
    if (!code) return;
    var cat = $(this).attr('data-category') || $(this).data('category') || '';
    if (typeof notify === 'function') notify('[' + code + '] 현재 사이트 메타 갱신을 요청합니다...', 'info');

    globalSendCommand('db_refresh_in_place', String(code), cat, null, function(ret){
        if (typeof notify === 'function') notify(ret.msg || '갱신 완료', ret.ret === 'success' ? 'success' : 'warning');
        if (ret && (ret.ret === 'success' || ret.committed && ret.is_updated)) {
            window.globalRequestSearch(null, true);
        }
    });
});

$(document).on('click', '.btn_modal_refresh_in_place', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    if (dbEditBusy($modal)) return;
    var $dropdown = $(this).closest('.dropdown');
    var $toggleBtn = $dropdown.find('.custom-dropdown-toggle');
    $dropdown.removeClass('show').find('.dropdown-menu').removeClass('show');

    var code = $modal.find('#edit_code').val();
    if (!code) return;
    var row = $modal.data('row_data') || {};
    var cat = row.category || get_list_context().category || '';
    if (typeof notify === 'function') notify('[' + code + '] 현재 사이트 메타 갱신을 요청합니다...', 'info');

    setModalLoadingState($modal, true, '현재 사이트 메타데이터 갱신 중...', $toggleBtn);

    globalSendCommand('db_refresh_in_place', String(code), cat, null, function(ret){
        if (typeof notify === 'function') notify(ret.msg || '갱신 완료', ret.ret === 'success' ? 'success' : 'warning');
        if (!itemModalCurrent($modal,row)) return;
        if (ret && ret.site_updated === false && ret.committed === true && ret.is_updated) {
            applyItemImageResult($modal,row,null,null,function(){
                if (itemModalCurrent($modal,row)) setModalLoadingState($modal,false,'',$toggleBtn);
            });
        } else if (ret && ret.ret === 'success') {
            reloadDbEditModalData(code, cat, $modal, function(ok, cancelled){
                if (!cancelled || itemModalCurrent($modal,row)) setModalLoadingState($modal, false, '', $toggleBtn);
            });
        } else {
            setModalLoadingState($modal, false, '', $toggleBtn);
        }
    });
});

$(document).off('click', '.btn_refresh_auto_search').on('click', '.btn_refresh_auto_search', function(e){
    e.preventDefault();
    var $dropdown = $(this).closest('.dropdown');
    $dropdown.removeClass('show').find('.dropdown-menu').removeClass('show');

    var code = $(this).attr('data-code') || $(this).data('code');
    if (!code) return;
    var cat = $(this).attr('data-category') || $(this).data('category') || '';
    if (typeof notify === 'function') notify('[' + code + '] 전체 사이트 재검색을 요청합니다...', 'info');

    globalSendCommand('db_refresh_auto_search', String(code), cat, null, function(ret){
        if (typeof notify === 'function') notify(ret.msg || '재검색 완료', ret.ret === 'success' ? 'success' : 'warning');
        if (ret && (ret.ret === 'success' || ret.committed && ret.is_updated)) {
            window.globalRequestSearch(null, true);
        }
    });
});

$(document).on('click', '.btn_modal_refresh_auto_search', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    if (dbEditBusy($modal)) return;
    var $dropdown = $(this).closest('.dropdown');
    var $toggleBtn = $dropdown.find('.custom-dropdown-toggle');
    $dropdown.removeClass('show').find('.dropdown-menu').removeClass('show');

    var code = $modal.find('#edit_code').val();
    if (!code) return;
    var row = $modal.data('row_data') || {};
    var cat = row.category || get_list_context().category || '';
    if (typeof notify === 'function') notify('[' + code + '] 전체 사이트 재검색을 요청합니다...', 'info');

    setModalLoadingState($modal, true, '전체 사이트 재검색 중...', $toggleBtn);

    globalSendCommand('db_refresh_auto_search', String(code), cat, null, function(ret){
        if (typeof notify === 'function') notify(ret.msg || '재검색 완료', ret.ret === 'success' ? 'success' : 'warning');
        if (!itemModalCurrent($modal,row)) return;
        if (ret && ret.site_updated === false && ret.committed === true && ret.is_updated) {
            applyItemImageResult($modal,row,null,null,function(){
                if (itemModalCurrent($modal,row)) setModalLoadingState($modal,false,'',$toggleBtn);
            });
        } else if (ret && ret.ret === 'success') {
            reloadDbEditModalData(ret.data && ret.data.code || code, cat, $modal, function(ok, cancelled){
                if (!cancelled || itemModalCurrent($modal,row)) setModalLoadingState($modal, false, '', $toggleBtn);
            });
        } else {
            setModalLoadingState($modal, false, '', $toggleBtn);
        }
    });
});

$(document).on('change', '#check_all_meta', function(){
    var isChecked = $(this).is(':checked');
    $('.meta-item-chk').prop('checked', isChecked);
});

$(document).on('change', '.meta-item-chk', function(){
    var totalCount = $('.meta-item-chk').length;
    var checkedCount = $('.meta-item-chk:checked').length;
    $('#check_all_meta').prop('checked', totalCount > 0 && totalCount === checkedCount);
});

$(document).off('click', '#btn_delete_selected').on('click', '#btn_delete_selected', function(e){
    e.preventDefault();
    var targets = [];
    $('.meta-item-chk:checked').each(function(){
        var codeVal = $(this).val();
        if (codeVal) targets.push({kind:'item', code:codeVal, category:$(this).attr('data-category') || get_list_context().category});
    });

    if (targets.length === 0) {
        if (typeof notify === 'function') notify('삭제할 항목을 먼저 선택하세요.', 'warning');
        return;
    }
    openMetadataDeleteModal(targets);
});

$(document).off('click', '.btn_delete_db').on('click', '.btn_delete_db', function(e){
    e.preventDefault();
    var code = $(this).data('code');
    if (!code) return;
    var cat = $(this).attr('data-category') || $(this).data('category') || '';
    openMetadataDeleteModal([{kind:'item', code:code, category:cat || get_list_context().category}]);
});

function openMetadataClearModal(category) {
    if (['JAV_CEN','JAV_UNCEN','WESTERN','AV_ALL'].indexOf(category) === -1 || $('#metadataClearModal').length) return;
    var $modal = $('<div class="modal fade metadata-delete-modal" id="metadataClearModal" tabindex="-1" role="dialog" aria-labelledby="metadataClearTitle">' +
        '<div class="modal-dialog metadata-delete-dialog" role="document"><div class="modal-content metadata-delete-content">' +
        '<div class="modal-header"><h5 id="metadataClearTitle" class="modal-title">작품 카테고리 초기화</h5><button type="button" class="close" data-dismiss="modal" aria-label="닫기">&times;</button></div>' +
        '<div class="modal-body"><p role="status"><span class="clear-spinner spinner-border spinner-border-sm mr-2"></span><span class="clear-summary"></span></p>' +
        '<div class="clear-categories"></div><p class="small text-muted">DB만 초기화하면 파일은 유지됩니다. DB 및 미디어 초기화는 공식·사용자 이미지, 트레일러·프리뷰를 포함합니다. 원본 영화와 외부 공유 GDS는 제외합니다.</p>' +
        '<p class="clear-notice small text-muted"></p><div class="clear-error text-danger" role="alert"></div><button type="button" class="btn btn-outline-secondary btn-sm clear-retry" hidden>다시 조회</button></div>' +
        '<div class="modal-footer"><button type="button" class="btn btn-secondary" data-dismiss="modal">취소</button><button type="button" class="btn btn-outline-danger clear-db" disabled>DB만 초기화</button><button type="button" class="btn btn-danger clear-all" disabled>DB 및 미디어 초기화</button></div></div></div></div>').appendTo('body');
    var closed = false, busy = false, pending = false, locked = false, serial = 0, plan = null;
    $modal.on('hide.bs.modal', function(e){ if (busy) e.preventDefault(); else closed = true; });
    $modal.on('hidden.bs.modal', function(){ closed = true; $modal.remove(); if ($('.modal.show').length) $('body').addClass('modal-open'); });
    function load() {
        if (closed || busy || pending || locked) return;
        pending = true; plan = null; var version = ++serial, settled = false;
        $modal.find('.clear-db,.clear-all').prop('disabled', true);
        $modal.find('.clear-retry').prop('hidden', true);
        $modal.find('.clear-spinner').show(); $modal.find('.clear-error,.clear-categories').empty();
        $modal.find('.clear-summary').text(category + ' 초기화 요약을 확인하고 있습니다…');
        function received(ret) {
            if (closed || version !== serial || settled) return;
            settled = true; pending = false; $modal.find('.clear-spinner').hide();
            var data = ret && ret.data;
            if (!ret || ret.ret !== 'success' || !data || data.category !== category || !Number.isInteger(data.count) || data.count < 0 ||
                    typeof data.token !== 'string' || !data.token || !Array.isArray(data.categories) || !data.categories.length || data.categories.length > 3) {
                $modal.find('.clear-summary').text('초기화 요약을 확인하지 못했습니다.');
                $modal.find('.clear-error').text('삭제는 실행되지 않았습니다. 다시 조회하세요.');
                $modal.find('.clear-retry').prop('hidden', false); return;
            }
            plan = data; $modal.find('.clear-summary').text(category + ' · DB 작품 ' + data.count + '건');
            data.categories.forEach(function(row){
                var labels = {poster:'포스터',landscape:'가로 커버',fanart:'팬아트',trailer:'트레일러',preview:'프리뷰'};
                var media = Object.keys(row.registered_media || {}).map(function(kind){ return (labels[kind] || '기타') + ' ' + row.registered_media[kind] + '개'; }).join(', ');
                $('<p class="small"></p>').text(row.category + ': 작품 ' + row.count + '건 · DB 등록 미디어 ' + (media || '없음')).appendTo($modal.find('.clear-categories'));
            });
            $modal.find('.clear-notice').text(data.notice || '실제 저장소 파일 수는 아직 확인하지 않았습니다.');
            $modal.find('.clear-db,.clear-all').prop('disabled', false);
        }
        try { metadataSendCommand('db_clear_preview', category, null, null, received, null, false); } catch (e) { received(null); }
    }
    $modal.find('.clear-retry').on('click', load);
    $modal.find('.clear-db,.clear-all').on('click', function(){
        if (closed || busy || pending || locked || !plan) return;
        var mode = $(this).hasClass('clear-all') ? 'all' : 'db', token = plan.token, settled = false;
        plan = null; busy = true; $modal.find('button').prop('disabled', true); $modal.find('.clear-spinner').show();
        $modal.find('.clear-summary').text(mode === 'all' ? 'DB 및 관리 미디어를 초기화하는 중…' : '작품 DB를 초기화하는 중…');
        function received(ret) {
            if (closed || settled) return;
            settled = true; busy = false; $modal.find('.clear-spinner').hide();
            $modal.find('[data-dismiss="modal"]').prop('disabled', false);
            if (!ret || ret.uncertain || ret.commit_unknown || ret.status === 'unknown' || ['success','warning','error'].indexOf(ret.ret) === -1) {
                locked = true; $modal.find('.clear-retry').prop('hidden', true);
                $modal.find('.clear-summary').text('초기화 결과 확인이 필요합니다.');
                $modal.find('.clear-error').text('일부 DB 또는 파일이 이미 처리됐을 수 있어 재실행을 차단했습니다. 목록과 미완료 미디어 삭제 후처리를 확인하세요.');
                window.globalRequestSearch('1'); return;
            }
            if (ret.ret === 'success' || ret.db_committed) {
                notify(ret.msg || '초기화 결과를 확인하세요.', ret.ret === 'success' && !ret.cleanup_pending && !ret.person_works_pending ? 'success' : 'warning');
                $modal.modal('hide'); window.globalRequestSearch('1');
            } else {
                $modal.find('.clear-summary').text('초기화가 완료되지 않았습니다.');
                $modal.find('.clear-error').text(ret.msg || '새 요약을 조회한 뒤 다시 확인하세요.');
                $modal.find('.clear-retry').prop('hidden', false).prop('disabled', false);
            }
        }
        try { metadataSendCommand('db_clear_confirm', category, mode, token, received, null, false); } catch (e) { received(null); }
    });
    $modal.modal({backdrop:'static',keyboard:false}); load();
}

function openMetadataDeleteModal(targets) {
    var $existing = $('#metadataDeleteModal');
    if ($existing.length) return;
    var $modal = $('<div class="modal fade metadata-delete-modal" id="metadataDeleteModal" tabindex="-1" role="dialog" aria-labelledby="metadataDeleteTitle">' +
        '<div class="modal-dialog metadata-delete-dialog" role="document"><div class="modal-content metadata-delete-content">' +
        '<div class="modal-header"><h5 class="modal-title" id="metadataDeleteTitle">데이터 삭제</h5>' +
        '<button type="button" class="close" data-dismiss="modal" aria-label="닫기"><span aria-hidden="true">&times;</span></button></div>' +
        '<div class="modal-body"><p role="status" aria-live="polite"><span class="delete-spinner spinner-border spinner-border-sm mr-2" aria-hidden="true" style="display:none"></span>' +
        '<span class="delete-summary">관련 미디어 목록을 확인하고 있습니다.</span></p><div class="delete-targets small mb-2"></div>' +
        '<p class="small text-muted">DB만 삭제하면 파일은 유지됩니다. 전체 삭제에는 사용자 이미지와 프리뷰도 포함됩니다. 원본 영상과 외부 사이트·GDS 이미지는 삭제하지 않습니다.</p>' +
        '<div class="delete-error text-danger mb-2" role="alert"></div>' +
        '<button type="button" class="btn btn-outline-secondary btn-sm delete-retry mb-2" hidden>다시 조회</button>' +
        '<div class="delete-files"></div></div>' +
        '<div class="modal-footer"><button type="button" class="btn btn-secondary" data-dismiss="modal">취소</button>' +
        '<button type="button" class="btn btn-outline-danger delete-db" disabled>DB만 삭제</button>' +
        '<button type="button" class="btn btn-danger delete-all" disabled>전체 삭제</button></div></div></div></div>').appendTo('body');
    var payload = JSON.stringify(targets), plan = null, busy = false;
    var closed = false, previewPending = false, previewSerial = 0, resultLocked = false;
    $modal.on('hide.bs.modal', function(e){
        if (busy) e.preventDefault();
        else {
            closed = true;
            $modal.find('.delete-spinner').hide();
        }
    });
    $modal.on('hidden.bs.modal', function(){
        closed = true;
        $modal.find('.delete-spinner').hide();
        $modal.remove();
        if ($('.modal.show').length) $('body').addClass('modal-open');
    });
    function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
    function optionalText(value) { return value === undefined || value === null || typeof value === 'string'; }
    function validPlan(data) {
        return isObject(data) && Array.isArray(data.records) && data.records.length > 0 &&
            Array.isArray(data.files) && typeof data.token === 'string' && data.token.trim().length > 0 &&
            data.records.every(function(record){
                return isObject(record) && typeof record.code === 'string' && record.code.trim().length > 0 && optionalText(record.title);
            }) && data.files.every(function(file){
                return isObject(file) && typeof file.storage === 'string' && typeof file.media_type === 'string' &&
                    Array.isArray(file.owners) && file.owners.every(function(owner){ return typeof owner === 'string'; }) &&
                    typeof file.blocked === 'string' && typeof file.retained === 'string' &&
                    (file.is_user === undefined || typeof file.is_user === 'boolean') &&
                    optionalText(file.path) && optionalText(file.relative_path) && optionalText(file.file_id);
            });
    }
    function planError() {
        plan = null;
        $modal.find('.delete-db,.delete-all').prop('disabled', true);
        $modal.find('.delete-summary').text('삭제 목록을 불러오지 못했습니다.');
        $modal.find('.delete-error').text('관련 미디어 목록을 다시 조회하세요. 삭제는 실행되지 않았습니다.');
        $modal.find('.delete-retry').prop('hidden', false).prop('disabled', false);
    }
    function loadPlan() {
        if (closed || busy || previewPending || resultLocked) return;
        previewPending = true;
        var serial = ++previewSerial, settled = false;
        plan = null;
        $modal.find('.delete-db,.delete-all').prop('disabled', true);
        $modal.find('.delete-retry').prop('hidden', true).prop('disabled', true);
        $modal.find('.delete-spinner').show();
        $modal.find('.delete-summary').text('관련 미디어 목록을 확인하고 있습니다…');
        $modal.find('.delete-error,.delete-targets,.delete-files').empty();
        function received(ret) {
            if (closed || serial !== previewSerial || settled) return;
            settled = true;
            previewPending = false;
            $modal.find('.delete-spinner').hide();
            if (!isObject(ret) || ret.ret !== 'success' || !validPlan(ret.data)) {
                planError();
                return;
            }
            plan = ret.data;
            $modal.find('.delete-summary').text('DB ' + plan.records.length + '건 · 관련 미디어 ' + plan.files.length + '개');
            var $targets = $modal.find('.delete-targets').empty();
            plan.records.forEach(function(record){ $('<div></div>').text((record.title || '제목 없음') + ' [' + record.code + ']').appendTo($targets); });
            var $files = $modal.find('.delete-files').empty();
            if (!plan.files.length) $('<p class="text-muted">개인 저장소에 기록된 미디어가 없습니다.</p>').appendTo($files);
            plan.files.forEach(function(file){
                var mediaLabels = {poster:'포스터', landscape:'가로 커버', fanart:'팬아트', trailer:'트레일러', preview:'프리뷰', person:'인물 이미지'};
                var label = (file.storage === 'gdrive' ? 'GDrive' : '로컬') + ' · ' + (mediaLabels[file.media_type] || file.media_type) +
                    (file.is_user ? ' · 사용자 미디어' : '') + ' · ' + file.owners.join(', ');
                var $entry = $('<div class="border rounded p-2 mb-2"></div>').appendTo($files);
                $('<div class="small font-weight-bold"></div>').text(label).appendTo($entry);
                $('<div class="small"></div>').text(file.path || file.relative_path || '경로 정보 없음').appendTo($entry);
                if (file.file_id) $('<div class="small text-muted"></div>').text('파일 ID: ' + file.file_id).appendTo($entry);
                if (file.retained || file.blocked) $('<div class="small"></div>').addClass(file.retained ? 'text-info' : 'text-danger')
                    .text(file.retained ? '유지: ' + file.retained : '삭제 불가: ' + file.blocked).appendTo($entry);
            });
            $modal.find('.delete-db').prop('disabled', false);
            $modal.find('.delete-all').prop('disabled', plan.files.some(function(f){ return f.blocked && !f.retained; }));
        }
        try {
            metadataSendCommand('db_delete_preview', payload, null, null, received, null, false);
        } catch (error) {
            received(null);
        }
    }
    $modal.find('.delete-retry').on('click', loadPlan);
    $modal.find('.delete-db,.delete-all').on('click', function(){
        if (closed || resultLocked || !plan || busy || previewPending) return;
        var mode = $(this).hasClass('delete-all') ? 'all' : 'db';
        if (mode === 'all' && plan.files.some(function(f){ return f.blocked && !f.retained; })) return;
        var token = plan.token, settled = false;
        plan = null;
        busy = true;
        $modal.find('button').prop('disabled', true);
        $modal.find('.delete-spinner').show();
        $modal.find('.delete-summary').text(mode === 'all' ? 'DB 및 관련 미디어를 처리하는 중…' : 'DB 데이터를 삭제하는 중…');
        function received(ret) {
            if (closed || settled) return;
            settled = true;
            busy = false;
            $modal.find('.delete-spinner').hide();
            $modal.find('[data-dismiss="modal"]').prop('disabled', false);
            $modal.find('.delete-db,.delete-all').prop('disabled', true);
            var uncertain = !isObject(ret) || ret.uncertain === true || ret.commit_unknown === true || ret.status === 'unknown';
            var committed = isObject(ret) && (ret.ret === 'success' || ret.db_committed === true);
            if (uncertain || (!committed && ret.ret !== 'error')) {
                resultLocked = true;
                $modal.find('.delete-retry').prop('hidden', true).prop('disabled', true);
                $modal.find('.delete-summary').text('삭제 결과 확인이 필요합니다.');
                $modal.find('.delete-error').text('일부 DB 또는 파일은 이미 처리됐을 수 있어 재실행을 차단했습니다. 목록과 설정의 미완료 미디어 삭제 후처리를 확인하세요. 이 창은 닫을 수 있습니다.');
                window.globalRequestSearch(null, true);
            } else if (committed) {
                var warning = ret.ret !== 'success' || ret.status === 'partial' || ret.cleanup_pending || ret.maintenance_warnings || ret.person_works_pending;
                $modal.modal('hide');
                notify(warning ? 'DB 삭제 결과에 확인할 항목이 있습니다. 목록과 미완료 미디어 삭제 후처리를 확인하세요.' : 'DB 데이터 삭제가 완료되었습니다.', warning ? 'warning' : 'success');
                $('#check_all_meta').prop('checked', false);
                window.globalRequestSearch(null, true);
            } else {
                $modal.find('.delete-summary').text('삭제 요청이 완료되지 않았습니다.');
                $modal.find('.delete-error').text('다시 조회하여 새 삭제 목록을 확인한 뒤 실행하세요. 이전 요청은 자동으로 재시도하지 않습니다.');
                $modal.find('.delete-retry').prop('hidden', false).prop('disabled', false);
            }
        }
        try {
            metadataSendCommand('db_delete_confirm', payload, mode, token, received, null, false);
        } catch (error) {
            received(null);
        }
    });
    $modal.modal({backdrop:'static', keyboard:false});
    loadPlan();
}

// Item-only manual images: selected originals never share PERSON/global upload state.
function itemImageData(row) {
    var jd = row && row.json_data;
    if (typeof jd === 'string') { try { jd = JSON.parse(jd); } catch (e) { jd = {}; } }
    return jd && typeof jd === 'object' ? jd : {};
}
function itemHasUserImage(row, type) {
    var jd = itemImageData(row), kind = type === 'p' ? 'poster' : 'landscape';
    return (jd.media || []).concat(row.media || []).some(function(m) {
        return m && m.media_type === kind && (m.is_user || m.source === 'user' || /_user\.[a-z]+$/i.test(m.relative_path || ''));
    });
}
function itemImageControls(type) {
    return '<div class="user-image-tools border rounded p-2 mt-1" data-type="' + type + '">' +
        '<div class="small text-muted">사용자 이미지 파일 저장 (위 원본 URL 편집과 별도)</div>' +
        '<input type="file" class="user-image-file form-control-file small" accept="image/jpeg,image/png,image/webp">' +
        '<div class="input-group input-group-sm mt-1"><input class="user-image-url form-control" placeholder="불러올 원본 이미지 https://..."><div class="input-group-append"><button type="button" class="user-image-load btn btn-outline-secondary">URL 로드</button></div></div>' +
        '<img class="user-image-preview mt-1" alt="선택한 원본 미리보기" style="display:none;max-height:90px;max-width:100%">' +
        '<div class="user-image-status small text-muted">선택·미리보기 후 저장하세요 (JPEG/PNG/WebP, 32MB).</div>' +
        '<button type="button" class="user-image-save btn btn-sm btn-outline-success mt-1" disabled>_' + type + '_user 저장</button>' +
        (type === 'p' ? '<button type="button" class="user-image-refresh btn btn-sm btn-outline-secondary mt-1 ml-1">저장 상태 새조회</button>' : '') + '</div>';
}
function resetItemImageToolInputs($modal) {
    $modal.find('.user-image-tools').each(function() {
        var $tools = $(this);
        $tools.removeData('selection');
        $tools.find('.user-image-url, .user-image-file').val('');
        $tools.find('.user-image-preview').removeAttr('src').hide();
    });
}
function itemModalCurrent($modal, row) {
    return $modal && $modal.length && $modal.hasClass('show') && $modal.data('row_data') === row;
}
function dbEditBusy($modal) {
    return $modal.data('imageDetailLoading') || $modal.data('imageWriteBusy') || $modal.data('dbEditSaving');
}
function setDbEditDirty($modal, dirty) {
    $modal.data('dbEditDirty',!!dirty);
    $modal.find('#db_edit_dirty_hint').toggle(!!dirty);
}
function dbEditImageAllowed($modal) {
    if (dbEditBusy($modal) || $modal.data('imageDetailFailed') || $modal.data('imageWriteUncertain')) return false;
    if ($modal.data('dbEditDirty')) {
        if (typeof notify === 'function') notify('현재 수정된 메타 필드를 먼저 적용하세요.', 'warning');
        return false;
    }
    return true;
}
function itemImageWriteConfirmed(ret) {
    return ret && !ret.uncertain && !ret.cleanup_pending && ret.commit_state !== 'unknown' && ret.committed !== false && (ret.committed === true || ret.ret === 'success');
}
$(document).on('input change', '#edit_ui_code, #edit_rating, #edit_premiered, #edit_year, #edit_studio, #edit_series, #edit_director, #edit_runtime, #edit_genres, #edit_mpaa, #edit_title, #edit_tagline, #edit_plot, #edit_poster_url, #edit_landscape_url, #edit_fanarts, #edit_trailer_url', function(e) {
    if (e.originalEvent && !this.readOnly && !this.disabled) setDbEditDirty($(this).closest('.modal'),true);
});
function itemImageButtons($modal) {
    var busy = $modal.data('imageDetailFailed') || $modal.data('imageDetailLoading') || $modal.data('imageWriteBusy') || $modal.data('dbEditSaving') || $modal.data('imageWriteUncertain');
    $modal.find('#btn_save_db_edit, #btn_apply_db_edit').prop('disabled', !!busy);
    $modal.find('.custom-dropdown-toggle, .btn_modal_crop, .btn_modal_refresh_image_only, #btn_confirm_create_preview, .btn-delete-stored-video').prop('disabled',!!busy).toggleClass('disabled',!!busy);
    if (dbEditBusy($modal)) {
        $modal.find('.modal-body input:enabled:not([readonly]):not([type=hidden]), .modal-body textarea:enabled:not([readonly]), .modal-body select:enabled, #btn_open_actor_search_modal:enabled')
            .addClass('db-edit-input-locked').prop('disabled',true);
    } else {
        $modal.find('.db-edit-input-locked').prop('disabled',false).removeClass('db-edit-input-locked');
    }
    $modal.find('.user-image-save').each(function() {
        var selection = $(this).closest('.user-image-tools').data('selection');
        $(this).prop('disabled', !!busy || !selection || !selection.ready);
    });
}
function applyItemImageResult($modal, row, data, type, completed) {
    var settled = false, token = {}, code = row.code, category = row.category;
    function current() { return itemModalCurrent($modal,row) && row.code === code && row.category === category && $modal.data('imageDetailToken') === token; }
    function finish(ok, cancelled) {
        if (settled) return;
        settled = true;
        var owns = $modal.data('imageDetailToken') === token;
        try {
            if (owns) {
                $modal.removeData('imageDetailToken').data('imageDetailLoading',false).data('imageWriteBusy',false)
                    .data('imageDetailFailed',!ok && !cancelled);
                setModalLoadingState($modal,false);
                itemImageButtons($modal);
                if (!ok && !cancelled) $modal.find('.user-image-status').text('최신 이미지 상세 조회 실패. 저장 상태 새조회로 확인하세요.');
            }
        } finally {
            if (completed) completed(ok);
        }
    }
    if (!itemModalCurrent($modal,row) || data && (data.code && data.code !== code || data.category && data.category !== category)) {
        finish(false,true); return;
    }
    var previous = $modal.data('imageDetailToken');
    if (previous && previous.cancel) previous.cancel();
    token.cancel = function() { finish(false,true); };
    $modal.data('imageDetailToken',token).data('imageDetailLoading',true);
    $modal.off('hidden.bs.modal.imageDetail').one('hidden.bs.modal.imageDetail',token.cancel);
    itemImageButtons($modal);
    function apply(fresh) {
        if (!current()) { finish(false,true); return; }
        try {
            if (!fresh || fresh.code !== code || fresh.category !== category || !fresh.json_data) { finish(false); return; }
            var detailJson = typeof fresh.json_data === 'string' ? JSON.parse(fresh.json_data) : fresh.json_data;
            if (!detailJson || typeof detailJson !== 'object' || Array.isArray(detailJson)) { finish(false); return; }
            var jd = itemImageData(fresh), gallery = buildItemImageGallery(fresh);
            row.json_data = jd; row.media = fresh.media || jd.media || [];
            row.poster_url = gallery.poster; row.landscape_url = gallery.landscape;
            row.stored_images = jd.stored_images || fresh.stored_images;
            $modal.find('#preview_modal_img').off('load.prev_img error.prev_img').removeAttr('src data-src').removeData('src');
            $modal.data('preview_images',gallery.images).data('preview_idx',0);
            resetItemImageToolInputs($modal);
            syncItemImageFields($modal,gallery); update_modal_image_preview($modal); finish(true);
        } catch (err) {
            finish(false);
        }
    }
    try {
        if (data && data.json_data) { apply(data); return; }
        metadataSendCommand('get_meta_by_code',code,category,null,function(ret) {
            if (!current()) { finish(false,true); return; }
            if (ret && ret.ret === 'success') apply(ret.data); else finish(false);
        },null,false).fail(function() { finish(false,!current()); }).always(function() {
            if (!settled) finish(false,!current());
        });
    } catch (err) {
        finish(false,!current());
    }
}
function loadItemImageSelection(selection, value, isFile, context, alive, done) {
    selection.ready = false; selection.loading = true; selection.error = ''; selection.data = ''; selection.url = '';
    function fail(message) { if (alive()) { selection.loading = false; selection.error = message; done(false); } }
    function load(source, data) {
        if (!alive()) return;
        if (!data && !/^https?:\/\//i.test(source)) { fail('HTTP(S) 원본 이미지 URL을 입력하세요.'); return; }
        var image = new Image();
        image.onload = function() {
            if (!alive()) return;
            if (!image.naturalWidth || Math.max(image.naturalWidth,image.naturalHeight) > 16000 || image.naturalWidth * image.naturalHeight > 40000000) { fail('최대 16000px / 4000만 픽셀 이미지입니다.'); return; }
            selection.data = data ? source : ''; selection.url = data ? '' : source;
            selection.display = image.src; selection.ready = true; selection.loading = false; done(true);
        };
        image.onerror = function() { fail('선택한 이미지 로드에 실패했습니다. 다른 원본을 선택하세요.'); };
        image.src = data ? source : getSameOriginProxyUrl(source,context.site,context.category);
    }
    if (isFile) {
        if (!value || value.size > 32 * 1024 * 1024 || ['image/jpeg','image/png','image/webp'].indexOf(value.type) === -1) { fail('JPEG/PNG/WebP 파일 (최대 32MB)을 선택하세요.'); return; }
        var reader = new FileReader(); reader.onload = function(e) { load(e.target.result,true); };
        reader.onerror = reader.onabort = function() { fail('파일을 읽지 못했습니다. 다시 선택하세요.'); }; reader.readAsDataURL(value);
    } else load(getCleanSourceUrl(value || '').trim(),false);
}
function saveItemImage(context, selection, crop, completed) {
    if (!selection || !selection.ready || selection.loading || context.busy || context.uncertain) return;
    var origin = context.originModal, row = context.originRow;
    if (origin && (!itemModalCurrent(origin,row) || !dbEditImageAllowed(origin))) return;
    var type = crop ? 'p' : context.active;
    if (itemHasUserImage(context.row,type) && !confirm('기존 _' + type + '_user 이미지를 교체하시겠습니까?')) return;
    var source = {type:context.active,category:context.category};
    if (selection.data) source.data = selection.data; else source[crop ? 'crop_url' : 'url'] = selection.url;
    if (crop) { crop.source_type = context.active; crop.save_source_pl = false; }
    context.busy = true;
    if (origin) {
        origin.data('imageWriteBusy',true);
        setModalLoadingState(origin,true,'사용자 이미지 저장 중...');
        itemImageButtons(origin);
    }
    completed(null,true);
    var replied = false;
    function done(ret) {
        context.busy = false;
        if (origin && origin.data('row_data') === row) {
            origin.data('imageWriteBusy',false).data('imageWriteUncertain',context.uncertain);
            setModalLoadingState(origin,false);
        }
        if (context.alive()) {
            completed(ret,false);
            if (typeof notify === 'function') notify(ret.msg || '이미지 저장 결과',itemImageWriteConfirmed(ret) ? 'success' : 'warning');
        }
    }
    function received(ret) {
        if (replied) return;
        replied = true;
        if (!ret || (ret.ret === 'success' && (typeof ret.new_url !== 'string' || !ret.new_url || !ret.data || !ret.data.stored_images || !Array.isArray(ret.data.media)))) {
            ret = {ret:'error',uncertain:true,msg:'저장 응답 형식을 확인하지 못했습니다. 상세 상태를 새로 조회하세요.'};
        }
        context.uncertain = !!(ret.uncertain || ret.cleanup_pending || ret.commit_state === 'unknown' || ret.committed && ret.ret !== 'success');
        if (context.uncertain) ret = $.extend({},ret,{uncertain:true});
        if (origin && origin.data('row_data') === row) origin.data('imageWriteUncertain',context.uncertain);
        if (itemImageWriteConfirmed(ret) && !context.uncertain) {
            refreshItemImageDisplayCache(ret.data,ret.new_url);
            if (origin && itemModalCurrent(origin,row)) {
                reloadDbEditModalData(context.code,context.category,origin,function() { done(ret); },true);
                return;
            }
            if (typeof window.globalRequestSearch === 'function') window.globalRequestSearch(null,true);
        }
        done(ret);
    }
    try {
        return metadataSendCommand(crop ? 'crop_save' : 'crop_direct_save',context.code,crop ? JSON.stringify(crop) : '',JSON.stringify(source),received,{category:context.category})
            .fail(function() { received(null); });
    } catch (err) { received(null); }
}

function metaCropButtons(state) {
    var selection = state.sources[state.active], blocked = state.busy || state.uncertain || !selection.ready || !state.cropReady;
    $('#btn_save_crop_result, #btn_direct_save_user').prop('disabled',!!blocked);
    $('#btn_save_crop_result').html(state.busy ? '<i class="fa fa-spinner fa-spin"></i> 저장 중...' : '포스터로 저장 (_p_user)');
    $('#text_direct_save_user').text(state.busy ? '저장 중...' : '_' + state.active + '_user 저장');
    $('#imageCropModal').find('#btn_source_p, #btn_source_pl, #input_upload_p, #input_upload_pl, #btn_apply_crop_url').prop('disabled',!!state.busy);
}
function renderMetaCropSource(state) {
    var selection = state.sources[state.active], render = ++state.render;
    state.cropReady = false;
    if (cropperInstance) { cropperInstance.destroy(); cropperInstance = null; }
    var element = document.getElementById('cropper_image'); element.onload = element.onerror = null; element.removeAttribute('src');
    $('#text_direct_save_user').text('_' + state.active + '_user 저장');
    $('#input_crop_url').val(selection.url || '');
    ['p','pl'].forEach(function(t) { $('#btn_source_' + t).toggleClass('btn-primary font-weight-bold',t === state.active).toggleClass('btn-outline-light',t !== state.active); });
    $('#crop_footer_notice').text(state.uncertain ? '저장 결과 확인이 필요합니다. 다시 저장하지 말고 모달을 닫아 상세 상태를 새로 조회하세요.' : (selection.loading ? '이미지 로딩 중...' : selection.error || '크롭은 P만 저장합니다. PL 원본은 가로 커버 직접 저장을 이용하세요.'));
    metaCropButtons(state);
    if (!selection.ready || !state.alive()) return;
    function current() { return state.alive() && state.render === render && state.sources[state.active] === selection; }
    element.onload = function() {
        if (!current()) return; element.onload = null;
        cropperInstance = new Cropper(element,{aspectRatio:1/1.4225,viewMode:1,dragMode:'move',autoCropArea:1,responsive:true,restore:false,checkCrossOrigin:false,wheelZoomRatio:0.08,
            ready:function() { if (current()) { state.cropReady = true; metaCropButtons(state); } }});
    };
    element.onerror = function() { if (current()) { selection.ready = false; selection.error = '크롭 이미지 로드 실패'; renderMetaCropSource(state); } };
    element.src = selection.display;
}
function selectMetaCropImage(type, value, isFile) {
    var state = $('#imageCropModal').data('itemImageState'); if (!state || state.busy) return;
    state.active = type;
    var selection = {started:true}; state.sources[type] = selection;
    loadItemImageSelection(selection,value,isFile,state,function() { return state.alive() && state.sources[type] === selection; },function() { if (state.active === type) renderMetaCropSource(state); });
    renderMetaCropSource(state);
}
function activateMetaCropSource(state,type) {
    state.active = type;
    var selection = state.sources[type];
    if (!selection.started && state.initialSources[type]) {
        selection.started = true;
        loadItemImageSelection(selection,state.initialSources[type],false,state,function() {
            return state.alive() && state.sources[type] === selection;
        },function() { if (state.active === type) renderMetaCropSource(state); });
    }
    renderMetaCropSource(state);
}
function openMetaImageCrop(opts) {
    var $modal = $('#imageCropModal'), row = opts.row || {code:opts.code,category:opts.category};
    var state = {code:opts.code,category:opts.category,site:opts.site || '',row:row,originModal:opts.originModal || null,
        originRow:opts.originModal ? opts.originModal.data('row_data') : null,active:opts.raw_pl ? 'pl' : 'p',initialSources:{p:opts.raw_p || '',pl:opts.raw_pl || ''},sources:{p:{},pl:{}},render:0,busy:false,uncertain:false};
    state.alive = function() { return $modal.data('itemImageState') === state && $modal.hasClass('show'); };
    $modal.data('itemImageState',state); current_crop_target_type = 'meta'; custom_upload_payload = null;
    $('#crop_meta_sources,#lbl_upload_p,#lbl_upload_pl,#btn_direct_save_user').show(); $('#lbl_upload_person,#crop_url_bar').hide();
    $('#input_crop_url,#input_upload_p,#input_upload_pl').val('');
    $('#crop_modal_title').text('[' + state.code + '] 사용자 이미지'); $('#btn_save_crop_result').text('포스터로 저장 (_p_user)');
    $modal.off('shown.bs.modal.itemImages').one('shown.bs.modal.itemImages',function() {
        activateMetaCropSource(state,state.active);
    });
    $modal.modal('show');
}
$(document).on('change','.user-image-file',function() {
    var file = this.files && this.files[0]; $(this).val(''); if (file) loadDbItemImage($(this).closest('.user-image-tools'),file,true);
}).on('click','.user-image-load',function() {
    var $tools = $(this).closest('.user-image-tools'); loadDbItemImage($tools,$tools.find('.user-image-url').val(),false);
}).on('click','.user-image-save',function() {
    var $tools = $(this).closest('.user-image-tools'), $modal = $tools.closest('.modal'), row = $modal.data('row_data'); if (!row) return;
    var selection = $tools.data('selection'), context = {code:row.code,category:row.category,site:row.site,row:row,originModal:$modal,originRow:row,active:$tools.data('type')};
    context.alive = function() { return itemModalCurrent($modal,row) && $tools.data('selection') === selection; };
    saveItemImage(context,selection,null,function(ret,busy) {
        $tools.find('.user-image-status').text(busy ? '저장 중...' : ret.msg);
        $tools.find('.user-image-save').html(busy ? '<i class="fa fa-spinner fa-spin"></i> 저장 중...' : '_' + context.active + '_user 저장');
        itemImageButtons($modal);
    });
}).on('click','.user-image-refresh',function() {
    var $modal = $(this).closest('.modal'), row = $modal.data('row_data'); if (!row || $modal.data('imageDetailLoading') || $modal.data('imageWriteBusy') || $modal.data('dbEditSaving')) return;
    var button = $(this).prop('disabled',true);
    metadataSendCommand('get_meta_by_code',row.code,row.category,null,function(ret) {
        if (itemModalCurrent($modal,row) && ret.ret === 'success' && ret.data) {
            applyItemImageResult($modal,row,ret.data);
            // A fresh detail does not resolve a pending server receipt; reopening/recovery is required.
            $modal.find('.user-image-status').text($modal.data('imageWriteUncertain') ? '상태 조회 완료. 서버의 미완료 파일 게시/정리를 확인한 뒤 페이지를 새로 열어 다시 조회하세요.' : '최신 저장 상태 조회 완료');
        }
    },null,false).always(function() { button.prop('disabled',false); });
});
function loadDbItemImage($tools,value,isFile) {
    var $modal = $tools.closest('.modal'), row = $modal.data('row_data');
    if (!row || $modal.data('imageDetailLoading') || $modal.data('imageWriteBusy') || $modal.data('dbEditSaving')) return;
    var selection = {}; $tools.data('selection',selection); $tools.find('.user-image-preview').hide();
    $tools.find('.user-image-status').text('이미지 로딩 중...');
    loadItemImageSelection(selection,value,isFile,row,function() { return itemModalCurrent($modal,row) && $tools.data('selection') === selection; },function(ok) {
        $tools.find('.user-image-status').text(ok ? '미리보기 완료. 저장 버튼으로 확정하세요.' : selection.error);
        if (ok) $tools.find('.user-image-preview').attr('src',selection.display).show();
        itemImageButtons($modal);
    }); itemImageButtons($modal);
}

function openCropModal(opts) {
    if ((opts.target || "meta") !== "person") return openMetaImageCrop(opts);
    $("#imageCropModal").removeData("itemImageState");
    current_crop_target_type = opts.target || 'meta';
    custom_upload_payload = null;

    current_loaded_temp_path = null;
    $('#crop_url_bar').hide();
    $('#input_crop_url').val('');
    $('#btn_direct_save_user').hide();

    var defaultRatio = 1 / 1.4225;

    if (current_crop_target_type === 'person') {
        defaultRatio = 3 / 4;
        $('#crop_meta_sources').hide();
        $('#lbl_upload_pl').hide();
        $('#lbl_upload_p').hide();
        $('#lbl_upload_person').show();

        $('#crop_person_id').val(opts.id || opts.code || '');
        $('#crop_person_domain').val(opts.domain || 'JAV');
        $('#crop_target_code').val(opts.code || opts.id || '');

        var previewFileName = opts.filename_preview || ((opts.title || 'actor') + '_user.jpg');
        $('#crop_modal_title').text('[' + (opts.title || '인물') + '] 프로필 사진 크롭 & 등록');
        $('#crop_footer_notice').html('※ 저장 시 <code>' + previewFileName + '</code> 파일로 생성되어 대표 프로필로 적용됩니다.');
        $('#btn_save_crop_result').text('프로필 사진으로 저장 (_user)');

        $('#imageCropModal .btn-group button').removeClass('btn-info font-weight-bold').addClass('btn-outline-light');
        $('#btn_crop_ratio_portrait').removeClass('btn-outline-light').addClass('btn-info font-weight-bold');
    } else {
        defaultRatio = 1 / 1.4225;
        $('#crop_meta_sources').show();
        $('#lbl_upload_pl').show();
        $('#lbl_upload_p').show();
        $('#lbl_upload_person').hide();

        $('#crop_target_code').val(opts.code || '');
        $('#crop_target_category').val(opts.category || '');
        $('#crop_has_user_poster').val(opts.has_user ? 'true' : 'false');

        $('#crop_modal_title').text('[' + (opts.code || '') + '] ' + (opts.title || '') + ' - 포스터 크롭');
        $('#crop_footer_notice').html('※ 저장 시 <code>_p_user.jpg</code> 파일로 생성되며 기존 시스템 <code>_p.jpg</code>는 정리됩니다.');
        $('#btn_save_crop_result').text('포스터로 저장 (_p_user)');

        $('#imageCropModal .btn-group button').removeClass('btn-info font-weight-bold').addClass('btn-outline-light');
        $('#btn_crop_ratio_lock').removeClass('btn-outline-light').addClass('btn-info font-weight-bold');
    }

    modal_pl_url = opts.pl_url || '';
    modal_p_url = opts.p_url || '';
    active_source_type = modal_pl_url ? 'pl' : (modal_p_url ? 'p' : 'pl');

    $('#text_direct_save_user').text(active_source_type === 'p' ? '💾 _p_user 저장' : '💾 _pl_user 저장');
    $('#btn_source_pl').removeClass('btn-outline-light').addClass('btn-primary font-weight-bold');
    $('#btn_source_p').removeClass('btn-primary font-weight-bold').addClass('btn-outline-light');

    var initialUrl = opts.initial_url || '';

    var executeCropperInit = function() {
        var imageElement = document.getElementById('cropper_image');
        if (cropperInstance) {
            try { cropperInstance.destroy(); } catch(e){}
            cropperInstance = null;
        }

        if (!initialUrl) {
            imageElement.src = '';
            $('#crop_url_bar').slideDown(120);
            if (typeof notify === 'function') {
                notify('불러올 사진이 없습니다. 상단의 URL 입력 또는 사진 파일 업로드를 이용하세요.', 'info');
            }
            return;
        }

        var startCropperInstance = function() {
            if (cropperInstance) {
                try { cropperInstance.destroy(); } catch(e){}
                cropperInstance = null;
            }
            cropperInstance = new Cropper(imageElement, {
                aspectRatio: defaultRatio,
                viewMode: 1,
                dragMode: 'move',
                autoCropArea: 1.0,
                responsive: true,
                restore: false,
                checkCrossOrigin: false,
                zoomable: true,
                rotatable: true,
                scalable: true,
                wheelZoomRatio: 0.08,
                ready: function () {
                    try {
                        this.cropper.setCropBoxData(this.cropper.getCanvasData());
                    } catch(e){}
                }
            });
        };

        $(imageElement).off('load.crop_load error.crop_load')
            .one('load.crop_load', function() {
                startCropperInstance();
            })
            .one('error.crop_load', function() {
                if (cropperInstance) {
                    try { cropperInstance.destroy(); } catch(e){}
                    cropperInstance = null;
                }
                imageElement.src = '';
                $('#crop_url_bar').slideDown(120);
                if (typeof notify === 'function') {
                    notify('이미지를 불러오지 못했습니다. 상단의 URL 입력 또는 사진 업로드를 이용하세요.', 'warning');
                }
            });

        imageElement.src = initialUrl;
        if (imageElement.complete && imageElement.naturalWidth > 0) {
            startCropperInstance();
        }
    };

    $('#imageCropModal').modal('show');
    $('#imageCropModal').one('shown.bs.modal', function () {
        if (typeof Cropper === 'undefined') {
            if ($('link[href*="cropper"]').length === 0) {
                $('head').append('<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/cropperjs/1.5.13/cropper.min.css" />');
            }
            $.getScript('https://cdnjs.cloudflare.com/ajax/libs/cropperjs/1.5.13/cropper.min.js', function() {
                executeCropperInit();
            });
        } else {
            executeCropperInit();
        }
    });
}

$(document).off('click', '.btn_crop_modal').on('click', '.btn_crop_modal', function(e){
    e.preventDefault();
    var $dropdown = $(this).closest('.dropdown');
    $dropdown.removeClass('show').find('.dropdown-menu').removeClass('show');

    var idx = parseInt($(this).attr('data-idx') || $(this).data('idx'), 10);
    var row = (current_data && !isNaN(idx) && idx >= 0 && idx < current_data.length) ? current_data[idx] : null;
    if (!row) {
        if (typeof notify === 'function') notify('편집 대상 데이터를 찾을 수 없습니다.', 'warning');
        return;
    }

    var jd = row.json_data;
    if (typeof jd === 'string') { try { jd = JSON.parse(jd); } catch (err) { jd = {}; } }
    if (!jd || typeof jd !== 'object') jd = {};

    var raw_pl = '';
    if (jd.thumb && Array.isArray(jd.thumb)) {
        for (var t = 0; t < jd.thumb.length; t++) {
            if (jd.thumb[t] && jd.thumb[t].aspect === 'landscape') { raw_pl = jd.thumb[t].value; break; }
        }
    }
    if (!raw_pl && jd.fanart && jd.fanart.length > 0) raw_pl = jd.fanart[0];
    if (!raw_pl && jd.original && jd.original.thumb) raw_pl = jd.original.thumb.landscape || '';

    var raw_p = row.poster_url || (jd.original && jd.original.thumb ? jd.original.thumb.poster : '') || '';

    var plUrl = getSameOriginProxyUrl(raw_pl, row.site, row.category);
    var pUrl = getSameOriginProxyUrl(raw_p, row.site, row.category);

    openCropModal({
        target: 'meta',
        code: row.code,
        category: row.category || get_list_context().category,
        title: row.title || '',
        row: row, site: row.site, raw_p: raw_p, raw_pl: raw_pl,
        pl_url: plUrl,
        p_url: pUrl,
        initial_url: plUrl || pUrl
    });
});

$(document).on('click', '.btn_modal_crop', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    var $dropdown = $(this).closest('.dropdown');
    $dropdown.removeClass('show').find('.dropdown-menu').removeClass('show');

    if (!dbEditImageAllowed($modal)) return;
    var row = $modal.data('row_data') || {};
    var jd = row.json_data;
    if (typeof jd === 'string') { try { jd = JSON.parse(jd); } catch (err) { jd = {}; } }
    if (!jd || typeof jd !== 'object') jd = {};

    var code = $modal.find('#edit_code').val() || row.code || '';
    if (!code) return;

    var raw_pl = $modal.find('#edit_landscape_url_final').val() || $modal.find('#edit_landscape_url').val() || '';
    if (!raw_pl && jd.thumb && Array.isArray(jd.thumb)) {
        for (var t = 0; t < jd.thumb.length; t++) {
            if (jd.thumb[t] && jd.thumb[t].aspect === 'landscape') { raw_pl = jd.thumb[t].value; break; }
        }
    }
    if (!raw_pl && jd.fanart && jd.fanart.length > 0) raw_pl = jd.fanart[0];
    if (!raw_pl && jd.original && jd.original.thumb) raw_pl = jd.original.thumb.landscape || '';

    var raw_p = $modal.find('#edit_poster_url_final').val() || row.poster_url || (jd.original && jd.original.thumb ? jd.original.thumb.poster : '') || '';

    var currentSite = row.site || $modal.find('#edit_site').val() || '';
    var plUrl = getSameOriginProxyUrl(raw_pl, currentSite, row.category);
    var pUrl = getSameOriginProxyUrl(raw_p, currentSite, row.category);

    openCropModal({
        target: 'meta',
        code: code,
        category: row.category || get_list_context().category,
        title: $modal.find('#edit_title').val() || '',
        row: row, site: currentSite, raw_p: raw_p, raw_pl: raw_pl, originModal: $modal,
        pl_url: plUrl,
        p_url: pUrl,
        initial_url: plUrl || pUrl
    });
});

$(document).on('click', '#btn_open_person_crop_modal, .btn_open_person_crop_modal', function(e){
    e.preventDefault();
    var $pModal = $(this).closest('.modal');
    var pId = $pModal.find('#p_edit_id').val() || '';
    var pIdx = $pModal.find('#p_edit_idx').val() || '';
    var pDomain = ($pModal.find('#p_edit_domain').val() || 'JAV').toUpperCase();
    var pNameKo = $pModal.find('#p_edit_name_ko').val().trim();
    var pNameOrg = $pModal.find('#p_edit_name_org').val().trim();
    var pNameEn = $pModal.find('#p_edit_name_en').val().trim();
    var displayName = pNameKo || pNameOrg || pNameEn || '인물';
    var cleanKo = pNameKo.replace(/\s+/g, '_');
    var cleanOrg = pNameOrg.replace(/\s+/g, '_');
    var cleanIdx = pIdx.replace(/\s+/g, '_');
    var filenamePreview = '';

    if (pDomain === 'WESTERN') {
        var baseName = pNameEn || pNameOrg || pNameKo || 'Actor';
        var cleanBase = baseName.replace(/\s+/g, '_');
        filenamePreview = cleanBase + (cleanIdx ? '_' + cleanIdx : '') + '_user.jpg';
    } else {
        var namePart = cleanKo || cleanOrg || '인물';
        if (cleanOrg && cleanOrg !== cleanKo) {
            namePart += '_(' + cleanOrg + ')';
        }
        filenamePreview = namePart + (cleanIdx ? '_' + cleanIdx : '') + '_user.jpg';
    }

    var curThumb = $pModal.find('#p_modal_preview_img').attr('data-src') || 
                   $pModal.find('#p_modal_preview_img').attr('src') || '';

    if (!curThumb || curThumb.indexOf('data:image/svg') !== -1 || curThumb.indexOf('No Photo') !== -1) {
        curThumb = $pModal.find('#p_edit_thumb').val() || '';
    }

    if (!curThumb || curThumb.indexOf('data:image/svg') !== -1) {
        var pGallery = $pModal.data('p_preview_images') || [];
        for (var g = 0; g < pGallery.length; g++) {
            if (pGallery[g] && pGallery[g].url && pGallery[g].url.startsWith('http')) {
                curThumb = pGallery[g].url;
                break;
            }
        }
    }

    if (curThumb.indexOf('data:image/svg') !== -1) {
        curThumb = '';
    }

    var initialUrl = getSameOriginProxyUrl(curThumb);

    openCropModal({
        target: 'person',
        id: pId || pIdx,
        code: pIdx || pId,
        domain: pDomain,
        title: displayName,
        filename_preview: filenamePreview,
        initial_url: initialUrl
    });
});

$(document).on('click', '#btn_view_person_json', function(e){
    e.preventDefault();
    var $pModal = $(this).closest('.modal');
    var pData = $pModal.data('person_data') || {};

    var displayName = pData.name_ko || pData.name_org || pData.name_en || '인물';
    $('#db_json_modal_title').text('[' + displayName + '] 인물 데이터 DB JSON 원본');
    $('#db_json_modal_textarea').val(JSON.stringify(pData, null, 2));
    $('#dbJsonViewModal').modal('show');
});

$('#imageCropModal').on('hidden.bs.modal', function () {
    $(this).removeData('itemImageState');
    if (cropperInstance) {
        cropperInstance.destroy();
        cropperInstance = null;
    }
    var img = document.getElementById('cropper_image');
    if (img) img.src = '';
    $('#input_upload_pl').val('');
    $('#input_upload_p').val('');
    $('#input_upload_person').val('');
    $('#input_crop_url').val('');
    $('#crop_url_bar').hide();
    custom_upload_payload = null;
});

$(document).on('click', '#btn_crop_ratio_lock', function(){
    if (cropperInstance) cropperInstance.setAspectRatio(1 / 1.4225);
    $('#imageCropModal .btn-group button').removeClass('btn-info font-weight-bold').addClass('btn-outline-light');
    $(this).removeClass('btn-outline-light').addClass('btn-info font-weight-bold');
});

$(document).on('click', '#btn_crop_ratio_portrait', function(){
    if (cropperInstance) cropperInstance.setAspectRatio(3 / 4);
    $('#imageCropModal .btn-group button').removeClass('btn-info font-weight-bold').addClass('btn-outline-light');
    $(this).removeClass('btn-outline-light').addClass('btn-info font-weight-bold');
});

$(document).on('click', '#btn_crop_ratio_square', function(){
    if (cropperInstance) cropperInstance.setAspectRatio(1 / 1);
    $('#imageCropModal .btn-group button').removeClass('btn-info font-weight-bold').addClass('btn-outline-light');
    $(this).removeClass('btn-outline-light').addClass('btn-info font-weight-bold');
});

$(document).on('click', '#btn_crop_ratio_free', function(){
    if (cropperInstance) cropperInstance.setAspectRatio(NaN);
    $('#imageCropModal .btn-group button').removeClass('btn-info font-weight-bold').addClass('btn-outline-light');
    $(this).removeClass('btn-outline-light').addClass('btn-info font-weight-bold');
});

$(document).on('click', '#btn_crop_rotate_left', function(){
    if (cropperInstance) cropperInstance.rotate(-90);
});

$(document).on('click', '#btn_crop_rotate_right', function(){
    if (cropperInstance) cropperInstance.rotate(90);
});

$(document).on('click', '#btn_crop_reset', function(){
    if (cropperInstance) {
        cropperInstance.reset();
    }
});

$(document).on('click', '#btn_source_pl', function(){
    var state = $('#imageCropModal').data('itemImageState');
    if (state) { if (!state.busy) { activateMetaCropSource(state,'pl'); } return; }
    active_source_type = 'pl';
    $(this).removeClass('btn-outline-light').addClass('btn-primary font-weight-bold');
    $('#btn_source_p').removeClass('btn-primary font-weight-bold').addClass('btn-outline-light');
    $('#text_direct_save_user').text('💾 _pl_user 저장');
    if (modal_pl_url && cropperInstance) cropperInstance.replace(modal_pl_url);
});

$(document).on('click', '#btn_source_p', function(){
    var state = $('#imageCropModal').data('itemImageState');
    if (state) { if (!state.busy) { activateMetaCropSource(state,'p'); } return; }
    active_source_type = 'p';
    $(this).removeClass('btn-outline-light').addClass('btn-primary font-weight-bold');
    $('#btn_source_pl').removeClass('btn-primary font-weight-bold').addClass('btn-outline-light');
    $('#text_direct_save_user').text('💾 _p_user 저장');
    if (modal_p_url && cropperInstance) cropperInstance.replace(modal_p_url);
});

$(document).on('click', '#btn_toggle_crop_url', function(e){
    e.preventDefault();
    $('#crop_url_bar').slideToggle(120, function(){
        if ($(this).is(':visible')) {
            $('#input_crop_url').trigger('focus').select();
        }
    });
});

$(document).on('click', '#btn_cancel_crop_url', function(e){
    e.preventDefault();
    $('#crop_url_bar').slideUp(120);
});

function applyDirectCropUrl() {
    var state = $('#imageCropModal').data('itemImageState');
    if (state) { selectMetaCropImage(state.active,$('#input_crop_url').val(),false); return; }
    var rawUrl = $('#input_crop_url').val().trim();
    if (!rawUrl) {
        if (typeof notify === 'function') notify('불러올 이미지 URL을 입력하세요.', 'warning');
        return;
    }

    var currentSite = get_list_context().type === 'person' ? '' : ($('#edit_site').val() || '');
    var proxyUrl = getSameOriginProxyUrl(rawUrl, currentSite);
    custom_upload_payload = JSON.stringify({ type: active_source_type, crop_url: rawUrl });

    var imageElement = document.getElementById('cropper_image');
    var targetRatio = (current_crop_target_type === 'person') ? (3 / 4) : (1 / 1.4225);

    if (cropperInstance) {
        cropperInstance.replace(proxyUrl);
    } else {
        imageElement.src = proxyUrl;
        cropperInstance = new Cropper(imageElement, {
            aspectRatio: targetRatio,
            viewMode: 1,
            dragMode: 'move',
            autoCropArea: 1.0,
            responsive: true,
            restore: false,
            checkCrossOrigin: false,
            zoomable: true,
            rotatable: true,
            scalable: true,
            wheelZoomRatio: 0.08
        });
    }

    $('#crop_url_bar').slideUp(120);
    if (current_crop_target_type === 'meta') {
        $('#btn_direct_save_user').show();
        var labelText = (active_source_type === 'p') ? '💾 _p_user 저장' : '💾 _pl_user 저장';
        $('#text_direct_save_user').text(labelText);
    }

    if (typeof notify === 'function') notify('URL 이미지를 성공적으로 불러왔습니다.', 'info');
}

$(document).on('click', '#btn_direct_save_user', function(e){
    e.preventDefault();
    var state = $('#imageCropModal').data('itemImageState'); if (!state || !state.cropReady) return;
    saveItemImage(state,state.sources[state.active],null,function(ret,busy) {
        metaCropButtons(state); if (!busy && itemImageWriteConfirmed(ret)) $('#imageCropModal').modal('hide');
        else if (!busy) renderMetaCropSource(state);
    });
});

$(document).on('click', '#btn_apply_crop_url', function(e){
    e.preventDefault();
    applyDirectCropUrl();
});

$(document).on('keydown', '#input_crop_url', function(e){
    if (e.key === 'Enter') {
        e.preventDefault();
        applyDirectCropUrl();
    } else if (e.key === 'Escape') {
        e.preventDefault();
        $('#crop_url_bar').slideUp(120);
    }
});

$(document).on('change', '#input_upload_pl, #input_upload_p', function(){
    var type = this.id === 'input_upload_p' ? 'p' : 'pl', file = this.files && this.files[0];
    $(this).val(''); if (file) selectMetaCropImage(type,file,true);
});

$(document).on('change', '#input_upload_person', function(e){
    var files = e.target.files;
    if (files && files.length > 0) {
        var reader = new FileReader();
        reader.onload = function(evt){
            custom_upload_payload = JSON.stringify({ type: 'person', data: evt.target.result });
            var imageElement = document.getElementById('cropper_image');
            if (cropperInstance) {
                cropperInstance.replace(evt.target.result);
            } else {
                imageElement.src = evt.target.result;
                cropperInstance = new Cropper(imageElement, {
                    aspectRatio: 3 / 4,
                    viewMode: 1,
                    dragMode: 'move',
                    autoCropArea: 1.0,
                    responsive: true,
                    restore: false,
                    checkCrossOrigin: false,
                    zoomable: true,
                    rotatable: true,
                    scalable: true,
                    wheelZoomRatio: 0.08
                });
            }
        };
        reader.readAsDataURL(files[0]);
    }
});

$(document).on('click', '#btn_save_crop_result', function(e){
    e.preventDefault();
    var state = $('#imageCropModal').data('itemImageState');
    if (state) {
        if (!cropperInstance || !state.cropReady) return;
        saveItemImage(state,state.sources[state.active],cropperInstance.getData(true),function(ret,busy) {
            metaCropButtons(state); if (!busy && itemImageWriteConfirmed(ret)) $('#imageCropModal').modal('hide');
            else if (!busy) renderMetaCropSource(state);
        }); return;
    }
    if (!cropperInstance) return;

    var btn = $(this);
    var origText = btn.text();
    var cropData = cropperInstance.getData(true);
    var cropJson = JSON.stringify(cropData);

    if (current_crop_target_type === 'person') {
        var personId = $('#crop_person_id').val();
        var personDomain = $('#crop_person_domain').val() || 'JAV';
        var directUrl = $('#input_crop_url').val().trim();

        btn.prop('disabled', true).text('저장 중...');

        var uploadPayload = '';
        try {
            var croppedCanvas = cropperInstance.getCroppedCanvas();
            if (croppedCanvas) {
                uploadPayload = JSON.stringify({ type: 'canvas', data: croppedCanvas.toDataURL('image/jpeg', 0.95) });
            }
        } catch (e_canvas) {
            uploadPayload = custom_upload_payload || '';
        }

        globalSendCommand('person_crop_save', personId, cropJson, uploadPayload, function(ret){
            btn.prop('disabled', false).text(origText);
            if (ret && ret.ret === 'success') {
                if (typeof notify === 'function') notify(ret.msg || '프로필 사진 저장 완료', 'success');
                $('#imageCropModal').modal('hide');
                custom_upload_payload = null;

                var $pModal = $('#personEditModal');
                if ($pModal.hasClass('show')) {
                    if (ret.person) {
                        renderPersonModalContent(ret.person, $pModal);
                    } else if (ret.new_url) {
                        var bustedUrl = ret.new_url + (ret.new_url.indexOf('?') === -1 ? '?' : '&') + '_t=' + Date.now();
                        $pModal.find('#p_edit_thumb').val(ret.new_url);
                        $pModal.find('#p_modal_preview_img').attr('src', bustedUrl).attr('data-src', bustedUrl).show();
                        $pModal.find('#p_modal_no_img').hide();
                    }
                }
                window.globalRequestSearch(null, true);
            } else {
                var errMsg = (ret && ret.msg) ? ret.msg : '저장에 실패했습니다.';
                if (typeof notify === 'function') notify(errMsg, 'warning');
            }
        }, { image_url: directUrl, domain: personDomain });
        return;
    }

});

(function() {
    var isDragging = false, offset = { x: 0, y: 0 };
    var $activeModal = null;

    function getModalStorageConfig($modal) {
        if ($modal.hasClass('metadata-delete-modal')) return null;
        var id = ($modal.attr('id') || '').toLowerCase();
        if (id.indexOf('person') !== -1) {
            return { key: 'person_edit_modal_geometry', defaultW: 880, defaultH: 580, minW: 600, minH: 400 };
        } else if (id.indexOf('actor') !== -1) {
            return { key: 'actor_search_modal_geometry', defaultW: 620, defaultH: 500, minW: 480, minH: 350 };
        } else if (id.indexOf('videopreview') !== -1) {
            return { key: 'video_preview_modal_geometry', defaultW: 920, defaultH: 560, minW: 380, minH: 260 };
        } else if (id.indexOf('crop') !== -1 || id.indexOf('imageenlarge') !== -1 || id.indexOf('dbjson') !== -1 || id.indexOf('pgadmin') !== -1) {
            return null;
        } else {
            return { key: 'db_edit_modal_geometry', defaultW: 880, defaultH: 580, minW: 600, minH: 400 };
        }
    }

    function applyModalGeometry($modal) {
        var cfg = getModalStorageConfig($modal);
        if (!cfg) return;

        var $dialog = $modal.find('.modal-dialog');
        var $content = $modal.find('.modal-content');
        if (!$dialog.length || !$content.length) return;

        var isClone = $modal.hasClass('dynamic-modal-clone');
        var saved = localStorage.getItem(cfg.key);

        if (saved) {
            try {
                var geom = JSON.parse(saved);
                var left = Math.max(10, Math.min(window.innerWidth - 200, geom.left));
                var top = Math.max(10, Math.min(window.innerHeight - 150, geom.top));

                var minW = cfg.minW || 380;
                var minH = cfg.minH || 260;
                var width = Math.max(minW, Math.min(window.innerWidth - 30, geom.width || cfg.defaultW));
                var height = Math.max(minH, Math.min(window.innerHeight - 30, geom.height || cfg.defaultH));

                if (isClone) {
                    left = Math.min(window.innerWidth - 300, left + 25);
                    top = Math.min(window.innerHeight - 200, top + 25);
                }

                $dialog.css({
                    position: 'fixed',
                    margin: '0',
                    left: left + 'px',
                    top: top + 'px',
                    width: width + 'px',
                    maxWidth: 'none',
                    transform: 'none'
                });
                $content.css({
                    width: width + 'px',
                    height: height + 'px'
                });
            } catch (e) {}
        }
    }

    $(document).on('show.bs.modal', '.modal', function() {
        applyModalGeometry($(this));
    });

    $(document).on('mouseup', '.modal-content', function() {
        var $modal = $(this).closest('.modal');
        var cfg = getModalStorageConfig($modal);
        if (!cfg) return;

        var $dialog = $modal.find('.modal-dialog');
        var $content = $(this);
        if ($dialog.length && $dialog[0].style.position === 'fixed') {
            var rect = $dialog[0].getBoundingClientRect();
            var geom = {
                left: rect.left,
                top: rect.top,
                width: $content.outerWidth(),
                height: $content.outerHeight()
            };
            try { localStorage.setItem(cfg.key, JSON.stringify(geom)); } catch(e) {}
        }
    });

    $(document).on('mousedown', '.modal-header', function(e) {
        if ($(e.target).closest('button, input, a, select, textarea').length > 0) return;
        var $modal = $(this).closest('.modal');
        if ($modal.length === 0 || $modal.attr('id') === 'imageEnlargeModal' || $modal.hasClass('metadata-delete-modal')) return;

        var $dialog = $modal.find('.modal-dialog');
        var $content = $modal.find('.modal-content');
        if ($dialog.length === 0 || $content.length === 0) return;

        isDragging = true;
        $activeModal = $modal;

        var rect = $dialog[0].getBoundingClientRect();
        offset.x = e.clientX - rect.left;
        offset.y = e.clientY - rect.top;
        $dialog.css({
            position: 'fixed',
            margin: '0',
            left: rect.left + 'px',
            top: rect.top + 'px',
            width: $content.outerWidth() + 'px',
            maxWidth: 'none',
            transform: 'none'
        });
    });

    $(document).on('mousemove', function(e){
        if (!isDragging || !$activeModal) return;
        var $dialog = $activeModal.find('.modal-dialog');
        if ($dialog.length === 0) return;
        var newLeft = e.clientX - offset.x;
        var newTop = e.clientY - offset.y;
        var dialogW = $dialog.outerWidth();
        newLeft = Math.max(0, Math.min(window.innerWidth - dialogW, newLeft));
        newTop = Math.max(0, Math.min(window.innerHeight - 60, newTop));
        $dialog.css({ left: newLeft + 'px', top: newTop + 'px' });
    }).on('mouseup', function(){
        if (isDragging && $activeModal) {
            isDragging = false;
            var cfg = getModalStorageConfig($activeModal);
            var $dialog = $activeModal.find('.modal-dialog');
            var $content = $activeModal.find('.modal-content');
            if (cfg && $dialog.length && $dialog[0].style.position === 'fixed') {
                var rect = $dialog[0].getBoundingClientRect();
                var geom = {
                    left: rect.left,
                    top: rect.top,
                    width: $content.outerWidth(),
                    height: $content.outerHeight()
                };
                try { localStorage.setItem(cfg.key, JSON.stringify(geom)); } catch(e) {}
            }
            $activeModal = null;
        }
    });
})();

$(document).on('click', '#btn_db_vacuum', function(e){
    e.preventDefault();
    var btn = $(this); var origText = btn.text(); btn.prop('disabled', true).text('최적화 중...');
    globalSendCommand('db_vacuum', null, null, null, function(ret){
        btn.prop('disabled', false).text(origText);
        if (typeof notify === 'function') notify(ret.msg, ret.ret == 'success' ? 'success' : 'warning');
    });
});

// 실시간 SSE 스트림 연결 및 배치 제어 엔진
var batchEventSource = null;
var batchStatusTimer = null;
var batchStartInFlight = false;

var batchSnapshotLogs = null;
var batchSnapshotStatus = {};

function applyBatchSnapshot(status, logs) {
    var bType = get_batch_type();
    var signature = JSON.stringify([bType, logs]);
    if (signature !== batchSnapshotLogs) {
        var $terminal = $('#batch_terminal_logs');
        $terminal.empty();
        logs.forEach(function(line) {
            $terminal.append('<div>' + $('<div>').text(line).html() + '</div>');
        });
        if ($terminal.length && $('#batch_log_autoscroll').is(':checked')) {
            $terminal.scrollTop($terminal[0].scrollHeight);
        }
        batchSnapshotLogs = signature;
    }
    var previous = batchSnapshotStatus[bType];
    if (previous && status) {
        if ((status.success || 0) > (previous.success || 0)) {
            requestThrottledBatchListRefresh(false);
        }
        if (previous.is_running && status.is_running === false && status.total > 0) {
            requestThrottledBatchListRefresh(true);
        }
    }
    updateBatchProgressUI(status);
}

function syncBatchStatus() {
    var bType = get_batch_type();
    globalSendCommand('db_batch_refresh_status', bType, null, null, function(ret){
        if (ret && ret.ret === 'success') {
            applyBatchSnapshot(ret.data, ret.logs || []);
        }
    }, { batch_type: bType });
}

var batchRefreshThrottleTimer = null;
var batchHasPendingRefresh = false;

function requestThrottledBatchListRefresh(immediate) {
    if (immediate) {
        if (batchRefreshThrottleTimer) {
            clearTimeout(batchRefreshThrottleTimer);
            batchRefreshThrottleTimer = null;
        }
        batchHasPendingRefresh = false;
        window.globalRequestSearch(null, true);
        return;
    }

    batchHasPendingRefresh = true;
    if (!batchRefreshThrottleTimer) {
        batchRefreshThrottleTimer = setTimeout(function() {
            batchRefreshThrottleTimer = null;
            if (batchHasPendingRefresh) {
                batchHasPendingRefresh = false;
                window.globalRequestSearch(null, true);
            }
        }, 3000);
    }
}

function appendBatchTerminalLog(message, eventType) {
    var $terminal = $('#batch_terminal_logs');
    if ($terminal.length === 0) return;

    var colorClass = '#58a6ff';
    if (eventType === 'warning') {
        colorClass = '#e3b341';
    } else if (eventType === 'error') {
        colorClass = '#f85149';
    }

    var lineHtml = '<div style="color: ' + colorClass + ';">' + $('<div>').text(message).html() + '</div>';
    $terminal.append(lineHtml);

    if ($('#batch_log_autoscroll').is(':checked')) {
        $terminal.scrollTop($terminal[0].scrollHeight);
    }
}

function updateBatchProgressUI(status) {
    if (!status) return;

    var bType = get_batch_type();
    var previous = batchSnapshotStatus[bType];
    var settings = function(value) {
        return JSON.stringify([value.mode, value.delay, value.batch_options || {}]);
    };
    $('#btn_batch_reset_panel').prop('disabled', !!status.is_running || batchStartInFlight)
        .attr('title', (status.is_running || batchStartInFlight) ? '작업 실행 중 또는 시작 처리 중에는 초기화할 수 없습니다.' : '작업 상태와 로그만 초기화합니다. 설정은 유지합니다.');
    if ((status.is_running || status.can_resume) && status.mode &&
            (!previous || (!previous.is_running && !previous.can_resume) || settings(previous) !== settings(status))) {
        // Restore once per saved configuration, allowing edits for a new restart while paused.
        $('#batch_mode').val(status.mode);
        renderBatchDynamicOptions();
        updateBatchDelayInputState();
        if (status.delay != null) $('#batch_delay').val(batchHasFixedDelay(status.mode) ? '0' : status.delay);
        var options = status.batch_options || {};
        $('#batch_mode_options_container input[type="checkbox"]').each(function() {
            var key = $(this).attr('data-opt-key') || $(this).attr('id');
            if (Object.prototype.hasOwnProperty.call(options, key)) $(this).prop('checked', options[key] === true);
        });
    }
    batchSnapshotStatus[bType] = status;

    var total = status.total || 0;
    var current = status.current || 0;
    var success = status.success || 0;
    var fail = status.fail || 0;
    var skipped = status.skipped || 0;

    var percent = total > 0 ? (current / total * 100).toFixed(1) : 0;
    $('#batch_progress_bar').css('width', percent + '%').text(percent + '%');

    if (status.is_running) {
        $('#btn_batch_start').hide();
        $('#batch_resume_btn_group').hide();
        $('#btn_batch_stop').show();
        $('#batch_badge_status').removeClass('badge-secondary badge-success badge-warning').addClass('badge-info').text('작업 진행 중');
        $('#batch_current_code_text').text(status.current_code || '진행 중');
        $('#batch_progress_bar').addClass('progress-bar-animated bg-info').removeClass('bg-success bg-danger bg-warning');
    } else {
        $('#btn_batch_stop').hide();
        $('#batch_progress_bar').removeClass('progress-bar-animated bg-info');

        if (status.can_resume) {
            $('#btn_batch_start').hide();
            $('#batch_resume_btn_group').css('display', 'inline-block');
            $('#batch_badge_status').removeClass('badge-info badge-secondary badge-success').addClass('badge-warning').text('일시 정지');
            $('#batch_progress_bar').addClass('bg-warning');
        } else {
            $('#batch_resume_btn_group').hide();
            $('#btn_batch_start').show();
            if (status.status === '완료') {
                $('#batch_badge_status').removeClass('badge-info badge-secondary badge-warning').addClass('badge-success').text('완료');
                $('#batch_progress_bar').addClass('bg-success');
            } else {
                $('#batch_badge_status').removeClass('badge-info badge-success badge-warning').addClass('badge-secondary').text(status.status || '대기 중');
            }
        }
        $('#batch_current_code_text').text(status.status || '대기 중');
    }

    var statsStr = '진행: ' + current.toLocaleString() + ' / ' + total.toLocaleString() + ' (성공: ' + success.toLocaleString() + ' | 실패: ' + fail.toLocaleString() + ' | 건너뜀: ' + skipped.toLocaleString() + ')';
    var elapsedStr = status.elapsed_str || '';
    var etaStr = status.eta_str || '';

    if (status.is_running) {
        if (elapsedStr) statsStr += ' | 소요: ' + elapsedStr;
        if (etaStr && etaStr !== '00:00') statsStr += ' | 남은시간: ' + etaStr;
    } else if (status.status === '완료') {
        if (elapsedStr) statsStr += ' | 총 소요: ' + elapsedStr;
    } else if (status.can_resume) {
        if (elapsedStr) statsStr += ' | 소요: ' + elapsedStr;
    }

    $('#batch_stats_text').text(statsStr);
}

function connectBatchSSE() {
    if (batchEventSource) {
        batchEventSource.close();
        batchEventSource = null;
    }

    if (typeof EventSource === 'undefined') {
        console.warn('[SSE] 브라우저가 EventSource를 지원하지 않습니다. 폴링으로 전환합니다.');
        if (!batchStatusTimer) {
            batchStatusTimer = setInterval(syncBatchStatus, 1500);
        }
        return;
    }

    var bType = get_batch_type();
    var sseUrl = '/' + package_name + '/normal/meta_db/batch_stream?type=' + encodeURIComponent(bType);
    batchEventSource = new EventSource(sseUrl);

    batchEventSource.onmessage = function(e) {
        try {
            var data = JSON.parse(e.data);
            if (data.type === 'init' || data.type === 'sync') {
                applyBatchSnapshot(data.status, data.logs || []);
            } else {
                appendBatchTerminalLog(data.message, data.type);
                updateBatchProgressUI(data.status);

                if (data.is_updated === true) {
                    requestThrottledBatchListRefresh(false);
                }

                if (data.status && data.status.is_running === false && data.status.total > 0) {
                    requestThrottledBatchListRefresh(true);
                }
            }
        } catch (err) {}
    };

    batchEventSource.onerror = function() {
        if (batchEventSource) {
            batchEventSource.close();
            batchEventSource = null;
        }
        if (!batchStatusTimer) {
            batchStatusTimer = setInterval(syncBatchStatus, 1500);
        }
    };
}

$(document).on('click', '#btn_batch_stop', function(e){
    e.preventDefault();
    var bType = get_batch_type();
    var bLabel = (bType === 'person') ? '인물' : '영상 메타';

    if (!confirm("진행 중인 " + bLabel + " 배치 갱신 작업을 중단하시겠습니까?")) return;

    var $btn = $(this);
    $btn.prop('disabled', true).text('중단 처리 중...');

    globalSendCommand('db_batch_refresh_stop', bType, null, null, function(ret){
        if (typeof notify === 'function') notify(ret.msg || '중단 요청이 전달되었습니다.', 'warning');
        $btn.prop('disabled', false).text('작업 중단');
        syncBatchStatus();
        requestThrottledBatchListRefresh(true);
    }, { batch_type: bType });
});

$(document).on('click', '#btn_batch_clear_log', function(e){
    e.preventDefault();
    $('#batch_terminal_logs').empty();
});

// AV 통합 페이지 진입 시 SSE 스트림 자동 연결 확인
$(document).ready(function(){
    if ($('#batch_terminal_logs').length > 0) {
        $('#btn_batch_start').show();
        $('#batch_resume_btn_group').hide();
        $('#btn_batch_stop').hide();

        // 실시간 서버 상태와 즉시 동기화
        syncBatchStatus();
        connectBatchSSE();
    }
});

function set_db_engine_view(val) {
    if (val === 'postgres') {
        $('#meta_db_engine_postgres_div').collapse('show');
        $('#meta_db_engine_sqlite_div').collapse('hide');
    } else {
        $('#meta_db_engine_sqlite_div').collapse('show');
        $('#meta_db_engine_postgres_div').collapse('hide');
    }
}

$(document).on('click', '#btn_open_pg_admin_modal', function(e){
    e.preventDefault();
    var mainHost = ($('#meta_db_pg_host').val() || '').trim();
    var mainPort = ($('#meta_db_pg_port').val() || '').trim();
    var mainDb = ($('#meta_db_pg_name').val() || '').trim();
    var mainUser = ($('#meta_db_pg_user').val() || '').trim();
    var mainPass = ($('#meta_db_pg_pass').val() || '').trim();

    $('#pg_target_host').val(mainHost || 'postgres');
    $('#pg_target_port').val(mainPort || '5432');
    $('#pg_target_db').val(mainDb || 'metadata');
    $('#pg_target_user').val(mainUser || 'metadata');
    $('#pg_target_pass').val(mainPass);
    $('#pgAdminModal').modal('show');
});

$(document).on('click', '#btn_test_db_conn', function(e){
    e.preventDefault();
    var db_type = $('input[name="meta_db_engine_type"]:checked').val() || 'sqlite';
    var conn_type = $('input[name="meta_db_pg_conn_type"]:checked').val() || 'tcp';
    var host = ($('#meta_db_pg_host').val() || '').trim() || 'postgres';
    var port = ($('#meta_db_pg_port').val() || '').trim() || '5432';
    var socket_dir = ($('#meta_db_pg_socket_dir').val() || '').trim() || '/var/run/postgresql';
    var user = ($('#meta_db_pg_user').val() || '').trim();
    var password = ($('#meta_db_pg_pass').val() || '').trim();
    var dbname = ($('#meta_db_pg_name').val() || '').trim();

    var final_host = (conn_type === 'socket') ? socket_dir : host;

    var connPayload = {
        db_type: db_type,
        conn_type: conn_type,
        host: final_host,
        port: port,
        user: user,
        password: password,
        dbname: dbname
    };

    globalSendCommand('db_test_connection', db_type, JSON.stringify(connPayload), null, function(ret){
        notify(ret.msg, ret.ret === 'success' ? 'success' : 'warning');
    });
});

$(document).on('click', '#btn_pg_test_admin, #btn_pg_create_db, #btn_pg_drop_db', function(e){
    e.preventDefault();
    var btn_id = $(this).attr('id');
    var action = (btn_id === 'btn_pg_test_admin') ? 'test_admin' : ((btn_id === 'btn_pg_create_db') ? 'create_db_and_user' : 'drop_db_and_user');

    var hostInput = $('#pg_target_host').val().trim();
    var host = hostInput || $('#pg_target_host').attr('placeholder') || 'postgres';
    if (host.indexOf(' ') !== -1) host = host.split(' ')[0];
    $('#pg_target_host').val(host);

    var portInput = $('#pg_target_port').val().trim();
    var port = portInput || $('#pg_target_port').attr('placeholder') || '5432';
    $('#pg_target_port').val(port);

    var admin_user = $('#pg_admin_user').val().trim() || 'postgres';
    $('#pg_admin_user').val(admin_user);

    var admin_pass = $('#pg_admin_pass').val().trim();
    var target_db = $('#pg_target_db').val().trim() || 'metadata';
    var target_user = $('#pg_target_user').val().trim() || 'metadata';
    var target_pass = $('#pg_target_pass').val().trim();

    if (!host) {
        if (typeof notify === 'function') notify('대상 서버 주소(Host)를 입력하세요.', 'warning');
        $('#pg_target_host').trigger('focus');
        return;
    }
    if (!admin_user) {
        if (typeof notify === 'function') notify('관리자 아이디(Superuser)를 입력하세요.', 'warning');
        $('#pg_admin_user').trigger('focus');
        return;
    }

    if (action !== 'test_admin') {
        if (!target_db || !target_user) {
            if (typeof notify === 'function') notify('생성/삭제할 대상 DB명과 유저명을 입력하세요.', 'warning');
            return;
        }
    }

    var btn = $(this);
    var origText = btn.text();
    btn.prop('disabled', true).text('처리 중...');

    var adminPayload = {
        action: action,
        host: host,
        port: port,
        admin_user: admin_user,
        admin_pass: admin_pass,
        target_db: target_db,
        target_user: target_user,
        target_pass: target_pass
    };

    globalSendCommand('db_pg_admin_action', action, JSON.stringify(adminPayload), null, function(ret){
        btn.prop('disabled', false).text(origText);
        notify(ret.msg, ret.ret === 'success' ? 'success' : 'warning');

        if (ret.ret === 'success' && action === 'create_db_and_user') {
            $('#meta_db_pg_host').val(host);
            $('#meta_db_pg_port').val(port);
            $('#meta_db_pg_name').val(target_db);
            $('#meta_db_pg_user').val(target_user);
            $('#meta_db_pg_pass').val(target_pass);
            $('#pgAdminModal').modal('hide');
        }
    });
});

// Poll each job with only one outstanding request. The generation number
// rejects callbacks belonging to a previous job after cancellation/restart.
var transfer_poll_version = 0;
var transfer_poll_request = null;
var transfer_poll_done = false;
function stop_transfer_status_timer() {
    transfer_poll_version++;
    if (transfer_timer !== null) {
        clearTimeout(transfer_timer);
        transfer_timer = null;
    }
    var pending = transfer_poll_request;
    transfer_poll_request = null;
    if (pending && typeof pending.abort === 'function') pending.abort();
}
function start_transfer_status_timer() {
    stop_transfer_status_timer();
    transfer_poll_done = false;
    var version = transfer_poll_version;
    function poll() {
        if (version !== transfer_poll_version || transfer_poll_done) return;
        transfer_timer = null;
        transfer_poll_request = $.ajax({
            url: '/' + package_name + '/ajax/meta_db/command',
            type: 'POST',
            cache: false,
            global: false,
            data: { command: 'db_transfer_status' },
            dataType: 'json',
            timeout: 10000,
            success: function(ret) {
                if (version !== transfer_poll_version || transfer_poll_done) return;
                if (!ret || ret.ret !== 'success' || !ret.data) {
                    $('#transfer_progress_status_text').text('진행 상태 조회 실패: 서버 응답이 올바르지 않습니다. 재시도합니다.');
                    return;
                }
                var data = ret.data;
                var total = data.total || 0;
                var current = data.current || 0;
                var inserted = data.inserted || 0;
                var updated = data.updated || 0;
                var skipped = data.skipped || 0;
                var fail = data.fail || 0;
                var mode = data.mode || 'merge';
                var pct = total > 0 ? Math.min(100, current / total * 100).toFixed(1) : '0.0';
                $('#transfer_progress_percent').text(pct + '%');
                $('#transfer_progress_bar').css('width', pct + '%').text(pct + '%');

                var statsText = '';
                if (mode === 'missing') {
                    statsText = '진행: ' + current.toLocaleString() + ' / ' + total.toLocaleString() + ' (신규: ' + inserted.toLocaleString() + ' | 건너뜀: ' + skipped.toLocaleString() + ' | 실패: ' + fail.toLocaleString() + ')';
                } else if (mode === 'merge') {
                    statsText = '진행: ' + current.toLocaleString() + ' / ' + total.toLocaleString() + ' (신규: ' + inserted.toLocaleString() + ' | 갱신: ' + updated.toLocaleString() + ' | 건너뜀: ' + skipped.toLocaleString() + ' | 실패: ' + fail.toLocaleString() + ')';
                } else {
                    statsText = '진행: ' + current.toLocaleString() + ' / ' + total.toLocaleString() + ' (복제: ' + inserted.toLocaleString() + ' | 실패: ' + fail.toLocaleString() + ')';
                }
                $('#transfer_progress_stats').text(statsText);
                $('#transfer_progress_status_text').text(data.status || '전송 진행 중...');
                if (data.current_code) $('#transfer_progress_code').text(data.current_code);

                var finished = data.is_running === false &&
                    (total > 0 || data.status === '완료' || /^(실패|오류)/.test(data.status || ''));
                if (finished) {
                    transfer_poll_done = true;
                    transfer_poll_version++;
                    transfer_poll_request = null;
                    $('#btn_transfer_start').prop('disabled', false).show();
                    $('#btn_transfer_stop').hide();
                    var ok = data.status === '완료' && fail === 0;
                    $('#transfer_progress_bar').removeClass('progress-bar-animated bg-primary bg-danger bg-success')
                        .addClass(ok ? 'bg-success' : 'bg-danger');
                    if (typeof notify === 'function') {
                        notify(data.status || '데이터 복제가 종료되었습니다.', ok ? 'success' : 'warning');
                    }
                }
            },
            error: function(xhr, status, error) {
                if (version !== transfer_poll_version || status === 'abort') return;
                var detail = xhr && (xhr.status === 401 || xhr.status === 403) ? '로그인이 만료되었거나 권한이 없습니다.'
                    : status === 'timeout' ? '서버 응답 시간이 초과되었습니다.'
                    : (error || status || '알 수 없는 통신 오류');
                $('#transfer_progress_status_text').text('진행 상태 조회 실패: ' + detail + ' (자동 재시도)');
            },
            complete: function() {
                if (version !== transfer_poll_version || transfer_poll_done) return;
                transfer_poll_request = null;
                transfer_timer = setTimeout(poll, 1000);
            }
        });
    }
    poll();
}

var import_status_timer = null;
var import_poll_version = 0;
var import_poll_request = null;
var import_poll_done = false;
function stop_import_status_timer() {
    import_poll_version++;
    if (import_status_timer !== null) {
        clearTimeout(import_status_timer);
        import_status_timer = null;
    }
    var pending = import_poll_request;
    import_poll_request = null;
    if (pending && typeof pending.abort === 'function') pending.abort();
}
function start_import_status_timer() {
    stop_import_status_timer();
    import_poll_done = false;
    var version = import_poll_version;
    function poll() {
        if (version !== import_poll_version || import_poll_done) return;
        import_status_timer = null;
        import_poll_request = $.ajax({
            url: '/' + package_name + '/ajax/meta_db/command',
            type: 'POST',
            cache: false,
            global: false,
            data: { command: 'db_import_status' },
            dataType: 'json',
            timeout: 10000,
            success: function(ret) {
                if (version !== import_poll_version || import_poll_done) return;
                if (!ret || ret.ret !== 'success' || !ret.data) {
                    $('#import_progress_status_text').text('진행 상태 조회 실패: 서버 응답이 올바르지 않습니다. 재시도합니다.');
                    return;
                }
                var data = ret.data;
                var total = data.total || 0;
                var current = data.current || 0;
                var inserted = data.inserted || 0;
                var updated = data.updated || 0;
                var skipped = data.skipped || 0;
                var fail = data.fail || 0;
                var pct = total > 0 ? Math.min(100, current / total * 100).toFixed(1) : '0.0';
                $('#import_progress_percent').text(pct + '%');
                $('#import_progress_bar').css('width', pct + '%').text(pct + '%');
                $('#import_progress_stats').text('신규: ' + inserted.toLocaleString() + ' | 갱신: ' + updated.toLocaleString() + ' | 건너뜀: ' + skipped.toLocaleString() + ' | 실패: ' + fail.toLocaleString());
                $('#import_progress_status_text').text(data.status || '임포트 진행 중...');
                if (data.current_code) $('#import_progress_code').text(data.current_code);

                var finished = data.is_running === false &&
                    (total > 0 || data.status === '완료' || /^(실패|오류)/.test(data.status || ''));
                if (finished) {
                    import_poll_done = true;
                    import_poll_version++;
                    import_poll_request = null;
                    $('#btn_db_import_merge, #btn_db_import_missing').prop('disabled', false).show();
                    $('#btn_db_import_stop').hide();
                    var ok = data.status === '완료' && fail === 0;
                    $('#import_progress_bar').removeClass('progress-bar-animated bg-info bg-danger bg-success')
                        .addClass(ok ? 'bg-success' : 'bg-danger');
                    if (typeof notify === 'function') {
                        notify(data.status || '임포트 작업이 종료되었습니다.', ok ? 'success' : 'warning');
                    }
                }
            },
            error: function(xhr, status, error) {
                if (version !== import_poll_version || status === 'abort') return;
                var detail = xhr && (xhr.status === 401 || xhr.status === 403) ? '로그인이 만료되었거나 권한이 없습니다.'
                    : status === 'timeout' ? '서버 응답 시간이 초과되었습니다.'
                    : (error || status || '알 수 없는 통신 오류');
                $('#import_progress_status_text').text('진행 상태 조회 실패: ' + detail + ' (자동 재시도)');
            },
            complete: function() {
                if (version !== import_poll_version || import_poll_done) return;
                import_poll_request = null;
                import_status_timer = setTimeout(poll, 1000);
            }
        });
    }
    poll();
}

$(document).on('click', '#btn_transfer_preflight', function(e){
    e.preventDefault();
    // A failed/retried preflight must never leave the previous approval usable.
    window._last_preflight_token = null;
    var dir = $('#meta_db_transfer_direction').val() || 'sqlite_to_pg';
    var mode = $('input[name="meta_db_transfer_mode"]:checked').val() || 'merge';
    var src = (dir === 'sqlite_to_pg') ? 'sqlite' : 'postgres';
    var tgt = (dir === 'sqlite_to_pg') ? 'postgres' : 'sqlite';

    $('#btn_transfer_preflight').prop('disabled', true).text('점검 중...');
    if (typeof notify === 'function') {
        notify('DB 양방향 복제 안전성 사전 점검(preflight)을 실행합니다...', 'info');
    }

    var payload = { src: src, tgt: tgt, mode: mode };

    $.ajax({
        url: '/' + package_name + '/ajax/meta_db/command',
        type: 'POST',
        cache: false,
        global: false,
        data: {
            command: 'db_transfer_preflight',
            arg1: src,
            arg2: tgt,
            arg3: JSON.stringify(payload)
        },
        dataType: 'json',
        success: function(ret){
            $('#btn_transfer_preflight').prop('disabled', false).text('사전 점검(Preflight)');
            if (!ret || ret.ret === 'error') {
                var err = (ret && ret.errors && ret.errors.join('\n')) || '사전 점검에 실패했습니다.';
                alert('❌ 사전 점검 실패:\n' + err);
                return;
            }
            var lines = [];
            lines.push('📋 [전송 사전 점검 결과]');
            lines.push('• 방향: ' + (ret.direction || (src + ' -> ' + tgt)) + ' (모드: ' + mode + ')');
            if (ret.recommendation) {
                lines.push('• 권장: ' + ret.recommendation);
            }
            if (ret.warnings && ret.warnings.length) {
                lines.push('\n⚠️ [주의/경고]');
                $.each(ret.warnings, function(i, w){ lines.push('  ' + w); });
            }
            if (ret.person_stats) {
                var ps = ret.person_stats;
                lines.push('\n👤 [인물(Person) 점검]');
                lines.push('  - 소스 총계: ' + (ps.source_total || 0).toLocaleString() + '명 | 대상 총계: ' + (ps.target_total || 0).toLocaleString() + '명');
                lines.push('  - 일치: ' + (ps.matched || 0).toLocaleString() + '명 | 신규: ' + (ps.new_people || 0).toLocaleString() + '명 | 모호/제외: ' + (ps.ambiguous_people || 0).toLocaleString() + '명');
                lines.push('  - 커스텀 사진 상이(보존): ' + (ps.custom_image_conflicts || 0) + '명 | 작품수(works_count) 차이: ' + (ps.works_count_diff || 0) + '명');
            }
            if (ret.item_stats) {
                var is = ret.item_stats;
                lines.push('\n🎬 [작품(Item) 점검]');
                lines.push('  - 소스 총계: ' + (is.source_total || 0).toLocaleString() + '건 | 대상 총계: ' + (is.target_total || 0).toLocaleString() + '건');
                lines.push('  - 신규 등록 대상: ' + (is.new_items || 0).toLocaleString() + '건 | 공통 작품: ' + (is.common_items || 0).toLocaleString() + '건');
                lines.push('  - 소스 최신: ' + (is.source_newer || 0) + '건 | 대상 최신(보존): ' + (is.target_newer || 0) + '건 | 시각 동일: ' + (is.identical_time || 0) + '건');
                lines.push('  - 인물 관계 소스0/대상유지: ' + (is.missing_relation_count || 0) + '건 | 배우 수동설정 상이: ' + (is.actor_override_conflicts || 0) + '건');
            }
            if (ret.auxiliary_stats) {
                var aux = ret.auxiliary_stats;
                lines.push('\n🛡️ [보조 감사 테이블]');
                lines.push('  - 대상 삭제 영수증: ' + (aux.target_delete_receipts || 0) + '건 | 마이그레이션 이력: ' + (aux.target_migration_history || 0) + '건');
                lines.push('  - 상태: ' + (aux.protection_status || '보조 감사 테이블 안전 보존'));
            }
            if (ret.preflight_token) {
                window._last_preflight_token = ret.preflight_token;
            }
            alert(lines.join('\n'));
        },
        error: function(xhr, status, error){
            $('#btn_transfer_preflight').prop('disabled', false).text('사전 점검(Preflight)');
            alert('❌ 통신 에러: ' + error);
        }
    });
});

$(document).on('change', '#meta_db_transfer_direction, input[name="meta_db_transfer_mode"]', function(){
    window._last_preflight_token = null;
});

$(document).on('click', '#btn_transfer_start', function(e){
    e.preventDefault();
    if (!window._last_preflight_token) {
        alert("⚠️ [사전 점검 필수] 데이터 전송을 시작하기 전에 반드시 [사전 점검(Preflight)]을 먼저 실행하여 충돌 및 차이를 확인해야 합니다.");
        return;
    }
    var dir = $('#meta_db_transfer_direction').val() || 'sqlite_to_pg';
    var mode = $('input[name="meta_db_transfer_mode"]:checked').val() || 'merge';
    var src = (dir === 'sqlite_to_pg') ? 'sqlite' : 'postgres';
    var tgt = (dir === 'sqlite_to_pg') ? 'postgres' : 'sqlite';

    var confirmClean = (mode === 'clean');
    var confirmDestructive = false;
    if (dir === 'pg_to_sqlite' && mode === 'clean') {
        if (!confirm("⚠️ [치명적 경고] 현재 선택은 'PostgreSQL ➔ SQLite3' (초기화)입니다.\n이 작업은 SQLite에만 저장된 신규 작품(450+건)과 배우(150+명)를 모두 영구 삭제합니다!\n정말 계속하시겠습니까?")) {
            return;
        }
        confirmDestructive = true;
    } else if (mode === 'clean') {
        var tgtLabel = (tgt === 'postgres') ? 'PostgreSQL' : 'SQLite3';
        if (!confirm("⚠️ [경고] 목적지(" + tgtLabel + ")의 모든 핵심 작품 및 인물 데이터가 삭제된 후 소스 데이터로 복제됩니다.\n(보조 감사 테이블은 보존됩니다)\n정말 계속하시겠습니까?")) {
            return;
        }
    }

    $('#btn_transfer_start').prop('disabled', true).hide();
    $('#btn_transfer_stop').show();

    $('#transfer_progress_div').slideDown(150);
    $('#transfer_progress_status_text').text('데이터 복제 작업을 시작합니다...');
    $('#transfer_progress_percent').text('0.0%');
    $('#transfer_progress_bar').css('width', '0%').text('0%').removeClass('bg-success bg-danger').addClass('progress-bar-animated bg-primary');
    $('#transfer_progress_stats').text('복제 준비 중...');
    $('#transfer_progress_code').text('-');

    if (typeof notify === 'function') {
        notify('DB 데이터 복제를 백그라운드에서 시작합니다...', 'info');
    }

    // Poll only after the server confirms that this job was accepted.
    stop_transfer_status_timer();

    var transferPayload = {
        src: src,
        tgt: tgt,
        mode: mode,
        confirm_clean: confirmClean,
        confirm_destructive_reverse: confirmDestructive,
        preflight_token: window._last_preflight_token || null
    };

    $.ajax({
        url: '/' + package_name + '/ajax/meta_db/command',
        type: 'POST',
        cache: false,
        global: false,
        data: {
            command: 'db_transfer_start',
            arg1: src,
            arg2: tgt,
            arg3: JSON.stringify(transferPayload)
        },
        dataType: 'json',
        success: function(ret){
            if (ret && ret.ret === 'success') {
                start_transfer_status_timer();
            } else {
                stop_transfer_status_timer();
                $('#btn_transfer_start').prop('disabled', false).show();
                $('#btn_transfer_stop').hide();
                if (typeof notify === 'function') {
                    notify('전송 요청 실패: ' + (ret ? ret.msg : '응답 없음'), 'warning');
                }
            }
        },
        error: function(xhr, status, error){
            stop_transfer_status_timer();
            $('#btn_transfer_start').prop('disabled', false).show();
            $('#btn_transfer_stop').hide();
            if (typeof notify === 'function') {
                notify('전송 통신 에러: ' + error, 'warning');
            }
        }
    });
});

$(document).on('click', '#btn_transfer_stop', function(e){
    e.preventDefault();
    if (!confirm("진행 중인 DB 전송 작업을 중단하시겠습니까?")) return;

    globalSendCommand('db_transfer_stop', null, null, null, function(ret){
        if (typeof notify === 'function') {
            notify(ret.msg || '전송 중단 요청이 전달되었습니다.', 'warning');
        }
    });
});

$(document).on('click', '#btn_db_import_stop', function(e){
    e.preventDefault();
    if (!confirm("진행 중인 임포트 작업을 중단하시겠습니까?")) return;

    globalSendCommand('db_import_stop', null, null, null, function(ret){
        if (typeof notify === 'function') {
            notify(ret.msg || '중단 요청이 전송되었습니다.', 'warning');
        }
    });
});

$(document).on('click', '#btn_db_import_merge, #btn_db_import_missing', function(e){
    e.preventDefault();
    var path = $('#meta_db_import_path').val();
    if (!path || !path.trim()) { 
        notify("경로를 입력하세요.", 'warning'); 
        return; 
    }
    
    var mode = ($(this).attr('id') === 'btn_db_import_merge') ? 'update' : 'missing';
    var mode_label = (mode === 'update') ? '스마트 병합' : '없는 것만';

    $('#btn_db_import_merge, #btn_db_import_missing').prop('disabled', true);
    $('#btn_db_import_stop').show();

    $('#import_progress_div').slideDown(150);
    $('#import_progress_status_text').text(mode_label + ' 임포트 작업을 시작합니다...');
    $('#import_progress_percent').text('0.0%');
    $('#import_progress_bar').css('width', '0%').text('0%').removeClass('bg-danger bg-success').addClass('progress-bar-animated bg-info');
    $('#import_progress_stats').text('임포트 준비 중...');
    $('#import_progress_code').text('-');

    if (typeof notify === 'function') {
        notify(mode_label + " 임포트 작업을 백그라운드에서 시작합니다...", 'info');
    }

    stop_import_status_timer();

    globalSendCommand('db_import', path, mode, null, function(ret){
        if (ret && ret.ret === 'success') {
            start_import_status_timer();
        } else {
            stop_import_status_timer();
            $('#btn_db_import_merge, #btn_db_import_missing').prop('disabled', false);
            $('#btn_db_import_stop').hide();
            if (typeof notify === 'function') {
                notify('임포트 요청 실패: ' + (ret ? ret.msg : '서버 응답 없음'), 'warning');
            }
        }
    });
});

$(document).on('click', '#btn_db_export_clean', function(e){
    e.preventDefault();

    var btn = $(this);
    var origText = btn.text();
    btn.prop('disabled', true).text('생성 중...');

    globalSendCommand('db_export', 'all', 'true', null, function(ret){
        btn.prop('disabled', false).text(origText);
        if (ret.ret === 'success') {
            notify(ret.msg, 'success');
        } else {
            notify('Export 실패: ' + (ret.msg || '알 수 없는 오류'), 'warning');
        }
    });
});

$(document).on('click', '.btn_open_sub_person_modal', function(e){
    e.preventDefault();
    var rawSubAttr = $(this).attr('data-sub-actor');
    if (!rawSubAttr) return;

    var subData = null;
    try {
        subData = JSON.parse(decodeURIComponent(rawSubAttr));
    } catch (err) {
        try { subData = JSON.parse(rawSubAttr); } catch (e2) {}
    }
    if (!subData) return;

    var currentDomain = $('#personEditModal').find('#p_edit_domain').val() || 'JAV';
    var subPersonObj = {
        id: null,
        domain: currentDomain,
        person_idx: subData.actor_id || '',
        name_org: subData.name_org || '',
        name_ko: subData.name_ko || '',
        name_en: subData.name_en || '',
        thumb: subData.site_img_url || '',
        media_src: {
            local_img_path: subData.local_img_path || '',
            google_fileid: subData.google_fileid || '',
            site_img_url: subData.site_img_url || '',
            site_img_urls: subData.site_img_url ? [subData.site_img_url] : []
        },
        extra_info: {
            birth: subData.birth || '',
            body_size: subData.body_size || '',
            bra_size: subData.bra_size || '',
            debut: subData.debut || '',
            info_url: subData.info_url || '',
            source_origin: 'merged_sub_view'
        },
        works: {},
        works_detailed: {}
    };

    var $subModal = getOrCreateModal('#personEditModal');
    renderPersonModalContent(subPersonObj, $subModal);
    $subModal.modal('show');
});

$(document).on('click', '#btn_toggle_sub_actors', function(e){
    e.preventDefault();
    var $tableDiv = $(this).closest('#p_merged_sub_actors_wrapper').find('#p_merged_sub_table_collapse');
    $tableDiv.slideToggle(150);
});

$(document).on('click', '.btn_person_sub_set_master', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    var personId = $(this).attr('data-person-id') || $(this).data('person-id') || $modal.find('#p_edit_id').val();
    var personIdx = $(this).attr('data-person-idx') || $(this).data('person-idx') || $modal.find('#p_edit_idx').val();
    var subId = $(this).attr('data-sub-id') || $(this).data('sub-id');

    if (!subId) {
        if (typeof notify === 'function') notify('대상 서브 ID가 없습니다.', 'warning');
        return;
    }

    if (!confirm('[' + subId + '] 인물을 이 레코드의 새로운 대표 ID 및 프로필로 지정하시겠습니까?')) return;

    var targetIdentifier = personId || personIdx || subId;
    globalSendCommand('person_sub_set_master', String(targetIdentifier), String(subId), null, function(ret){
        if (ret && ret.ret === 'success') {
            if (typeof notify === 'function') notify(ret.msg || '대표 지정 성공', 'success');
            $modal.modal('hide');
            window.globalRequestSearch(null, true);
        } else {
            var errMsg = (ret && (ret.msg || ret.message || ret.data)) ? (ret.msg || ret.message || ret.data) : (typeof ret === 'string' ? ret : '서버 응답 없음');
            if (typeof notify === 'function') notify('대표 지정 실패: ' + errMsg, 'warning');
        }
    });
});

$(document).on('click', '.btn_person_sub_split', function(e){
    e.preventDefault();
    var $modal = $(this).closest('.modal');
    var personId = $(this).attr('data-person-id') || $(this).data('person-id') || $modal.find('#p_edit_id').val();
    var personIdx = $(this).attr('data-person-idx') || $(this).data('person-idx') || $modal.find('#p_edit_idx').val();
    var subId = $(this).attr('data-sub-id') || $(this).data('sub-id');

    if (!subId) {
        if (typeof notify === 'function') notify('대상 서브 ID가 없습니다.', 'warning');
        return;
    }

    if (!confirm('[' + subId + '] 인물을 현재 그룹에서 분리하여 독립된 별도의 인물 레코드로 만드시겠습니까?\n(분리 후 재동기화 시에도 다시 합쳐지지 않습니다)')) return;

    var targetIdentifier = personId || personIdx || subId;
    globalSendCommand('person_sub_split', String(targetIdentifier), String(subId), null, function(ret){
        if (ret && ret.ret === 'success') {
            if (typeof notify === 'function') notify(ret.msg || '그룹 분리 성공', 'success');
            $modal.modal('hide');
            window.globalRequestSearch(null, true);
        } else {
            var errMsg = (ret && (ret.msg || ret.message || ret.data)) ? (ret.msg || ret.message || ret.data) : (typeof ret === 'string' ? ret : '서버 응답 없음');
            if (typeof notify === 'function') notify('그룹 분리 실패: ' + errMsg, 'warning');
        }
    });
});
